//! Divisor: splits every donation between approved care institutions in the
//! same transaction, following the table chosen by the community vote.
//!
//! The contract never holds a balance: tokens move straight from the donor to
//! each institution. Changing the table needs a council quorum and a public
//! waiting period. Institutions anchor the hash of their monthly aggregated
//! report here, so anyone can check a published report was not edited.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Map, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotEnoughCouncil = 1,
    NotCouncil = 2,
    DuplicateSigner = 3,
    BadTable = 4,
    UnknownInstitution = 5,
    NoPendingTable = 6,
    TooEarly = 7,
    NoInstitutions = 8,
    BadAmount = 9,
    BadConfig = 10,
    AlreadyAnchored = 11,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Share {
    pub institution: Address,
    /// Basis points, the whole table sums to 10_000.
    pub bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Table {
    pub version: u32,
    pub shares: Vec<Share>,
    /// Hash of the published vote tally that produced this table.
    pub vote_hash: BytesN<32>,
    /// Ledger timestamp from which the table is (or becomes) valid.
    pub effective_at: u64,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Council,
    Threshold,
    Delay,
    Token,
    Institutions,
    Suspended(Address),
    Current,
    Pending,
    Report(Address, u32),
    Donations,
}

#[contractevent(topics = ["donation"], data_format = "map")]
pub struct Donation {
    #[topic]
    pub donor: Address,
    pub amount: i128,
    pub table_version: u32,
    pub directed: bool,
}

#[contractevent(topics = ["donation_part"], data_format = "map")]
pub struct DonationPart {
    #[topic]
    pub institution: Address,
    pub amount: i128,
}

#[contractevent(topics = ["table_proposed"], data_format = "map")]
pub struct TableProposed {
    pub version: u32,
    pub vote_hash: BytesN<32>,
    pub effective_at: u64,
}

#[contractevent(topics = ["table_applied"], data_format = "map")]
pub struct TableApplied {
    pub version: u32,
    pub vote_hash: BytesN<32>,
}

#[contractevent(topics = ["report"], data_format = "map")]
pub struct ReportAnchored {
    #[topic]
    pub institution: Address,
    pub period: u32,
    pub hash: BytesN<32>,
}

#[contractevent(topics = ["institution"], data_format = "map")]
pub struct InstitutionChanged {
    #[topic]
    pub institution: Address,
    pub active: bool,
}

const BPS: u32 = 10_000;

#[contract]
pub struct Divisor;

fn require_quorum(env: &Env, signers: &Vec<Address>) -> Result<(), Error> {
    let council: Vec<Address> = env.storage().instance().get(&Key::Council).unwrap();
    let threshold: u32 = env.storage().instance().get(&Key::Threshold).unwrap();
    let mut seen: Map<Address, ()> = Map::new(env);
    for s in signers.iter() {
        if !council.contains(&s) {
            return Err(Error::NotCouncil);
        }
        if seen.contains_key(s.clone()) {
            return Err(Error::DuplicateSigner);
        }
        seen.set(s.clone(), ());
        s.require_auth();
    }
    if seen.len() < threshold {
        return Err(Error::NotEnoughCouncil);
    }
    Ok(())
}

fn active_institutions(env: &Env) -> Vec<Address> {
    let all: Vec<Address> = env
        .storage()
        .instance()
        .get(&Key::Institutions)
        .unwrap_or(Vec::new(env));
    let mut out = Vec::new(env);
    for i in all.iter() {
        if !env.storage().instance().has(&Key::Suspended(i.clone())) {
            out.push_back(i);
        }
    }
    out
}

fn validate_table(env: &Env, shares: &Vec<Share>) -> Result<(), Error> {
    if shares.is_empty() {
        return Err(Error::BadTable);
    }
    let all: Vec<Address> = env
        .storage()
        .instance()
        .get(&Key::Institutions)
        .unwrap_or(Vec::new(env));
    let mut sum: u32 = 0;
    let mut seen: Map<Address, ()> = Map::new(env);
    for s in shares.iter() {
        if !all.contains(&s.institution) {
            return Err(Error::UnknownInstitution);
        }
        if seen.contains_key(s.institution.clone()) || s.bps == 0 {
            return Err(Error::BadTable);
        }
        seen.set(s.institution.clone(), ());
        sum = sum.checked_add(s.bps).ok_or(Error::BadTable)?;
    }
    if sum != BPS {
        return Err(Error::BadTable);
    }
    Ok(())
}

/// Shares actually used for a donation: the current table without suspended
/// institutions, rescaled; or an equal split when there is no table yet.
fn effective_shares(env: &Env) -> Result<(u32, Vec<Share>), Error> {
    let active = active_institutions(env);
    if active.is_empty() {
        return Err(Error::NoInstitutions);
    }
    let current: Option<Table> = env.storage().instance().get(&Key::Current);
    let mut shares = Vec::new(env);
    let mut version = 0;
    if let Some(t) = current {
        version = t.version;
        for s in t.shares.iter() {
            if active.contains(&s.institution) {
                shares.push_back(s);
            }
        }
    }
    if shares.is_empty() {
        let n = active.len();
        for i in active.iter() {
            shares.push_back(Share {
                institution: i,
                bps: BPS / n,
            });
        }
    }
    Ok((version, shares))
}

#[contractimpl]
impl Divisor {
    pub fn __constructor(
        env: Env,
        council: Vec<Address>,
        threshold: u32,
        delay_secs: u64,
        token: Address,
    ) -> Result<(), Error> {
        if threshold == 0 || threshold > council.len() {
            return Err(Error::BadConfig);
        }
        let st = env.storage().instance();
        st.set(&Key::Council, &council);
        st.set(&Key::Threshold, &threshold);
        st.set(&Key::Delay, &delay_secs);
        st.set(&Key::Token, &token);
        st.set(&Key::Institutions, &Vec::<Address>::new(&env));
        st.set(&Key::Donations, &0u64);
        Ok(())
    }

    /// Approve a new institution address. Needs the council quorum, so a
    /// single person can never swap an institution's receiving address.
    pub fn add_institution(env: Env, signers: Vec<Address>, institution: Address) -> Result<(), Error> {
        require_quorum(&env, &signers)?;
        let mut all: Vec<Address> = env.storage().instance().get(&Key::Institutions).unwrap();
        if !all.contains(&institution) {
            all.push_back(institution.clone());
            env.storage().instance().set(&Key::Institutions, &all);
        }
        env.storage().instance().remove(&Key::Suspended(institution.clone()));
        InstitutionChanged { institution, active: true }.publish(&env);
        Ok(())
    }

    /// Suspend an institution at once (for example, a late report). Its share
    /// is spread over the others until the council reinstates it.
    pub fn suspend_institution(env: Env, signers: Vec<Address>, institution: Address) -> Result<(), Error> {
        require_quorum(&env, &signers)?;
        let all: Vec<Address> = env.storage().instance().get(&Key::Institutions).unwrap();
        if !all.contains(&institution) {
            return Err(Error::UnknownInstitution);
        }
        env.storage().instance().set(&Key::Suspended(institution.clone()), &());
        InstitutionChanged { institution, active: false }.publish(&env);
        Ok(())
    }

    /// Publish the table that came out of a vote. It only takes effect after
    /// the public waiting period, and anyone can then apply it.
    pub fn propose_table(
        env: Env,
        signers: Vec<Address>,
        shares: Vec<Share>,
        vote_hash: BytesN<32>,
    ) -> Result<u32, Error> {
        require_quorum(&env, &signers)?;
        validate_table(&env, &shares)?;
        let delay: u64 = env.storage().instance().get(&Key::Delay).unwrap();
        let current: Option<Table> = env.storage().instance().get(&Key::Current);
        let version = current.map(|t| t.version).unwrap_or(0) + 1;
        let effective_at = env.ledger().timestamp() + delay;
        let table = Table { version, shares, vote_hash: vote_hash.clone(), effective_at };
        env.storage().instance().set(&Key::Pending, &table);
        TableProposed { version, vote_hash, effective_at }.publish(&env);
        Ok(version)
    }

    pub fn apply_table(env: Env) -> Result<u32, Error> {
        let pending: Table = env
            .storage()
            .instance()
            .get(&Key::Pending)
            .ok_or(Error::NoPendingTable)?;
        if env.ledger().timestamp() < pending.effective_at {
            return Err(Error::TooEarly);
        }
        validate_table(&env, &pending.shares)?;
        env.storage().instance().set(&Key::Current, &pending);
        env.storage().instance().remove(&Key::Pending);
        TableApplied { version: pending.version, vote_hash: pending.vote_hash.clone() }.publish(&env);
        Ok(pending.version)
    }

    /// Donate. With `to` set, everything goes to that institution; otherwise
    /// the donation is split by the current table in this same transaction.
    /// The last share takes the rounding remainder, so nothing stays behind.
    pub fn donate(env: Env, donor: Address, amount: i128, to: Option<Address>) -> Result<(), Error> {
        donor.require_auth();
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        let token_id: Address = env.storage().instance().get(&Key::Token).unwrap();
        let tk = token::Client::new(&env, &token_id);
        let n: u64 = env.storage().instance().get(&Key::Donations).unwrap_or(0);
        env.storage().instance().set(&Key::Donations, &(n + 1));

        if let Some(inst) = to {
            if !active_institutions(&env).contains(&inst) {
                return Err(Error::UnknownInstitution);
            }
            tk.transfer(&donor, &inst, &amount);
            DonationPart { institution: inst, amount }.publish(&env);
            Donation { donor, amount, table_version: 0, directed: true }.publish(&env);
            return Ok(());
        }

        let (version, shares) = effective_shares(&env)?;
        let total_bps: i128 = shares.iter().map(|s| s.bps as i128).sum();
        let mut sent: i128 = 0;
        let last = shares.len() - 1;
        for (idx, s) in shares.iter().enumerate() {
            let part = if idx as u32 == last {
                amount - sent
            } else {
                amount * (s.bps as i128) / total_bps
            };
            if part > 0 {
                tk.transfer(&donor, &s.institution, &part);
                DonationPart { institution: s.institution.clone(), amount: part }.publish(&env);
            }
            sent += part;
        }
        Donation { donor, amount, table_version: version, directed: false }.publish(&env);
        Ok(())
    }

    /// An institution anchors the hash of its monthly aggregated report
    /// (period = yyyymm). Anchors cannot be overwritten.
    pub fn anchor_report(env: Env, institution: Address, period: u32, hash: BytesN<32>) -> Result<(), Error> {
        institution.require_auth();
        let all: Vec<Address> = env.storage().instance().get(&Key::Institutions).unwrap();
        if !all.contains(&institution) {
            return Err(Error::UnknownInstitution);
        }
        let key = Key::Report(institution.clone(), period);
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyAnchored);
        }
        env.storage().persistent().set(&key, &hash);
        ReportAnchored { institution, period, hash }.publish(&env);
        Ok(())
    }

    pub fn report(env: Env, institution: Address, period: u32) -> Option<BytesN<32>> {
        env.storage().persistent().get(&Key::Report(institution, period))
    }

    pub fn table(env: Env) -> Option<Table> {
        env.storage().instance().get(&Key::Current)
    }

    pub fn pending_table(env: Env) -> Option<Table> {
        env.storage().instance().get(&Key::Pending)
    }

    pub fn institutions(env: Env) -> Vec<Address> {
        active_institutions(&env)
    }

    pub fn shares(env: Env) -> Result<Vec<Share>, Error> {
        effective_shares(&env).map(|(_, s)| s)
    }

    pub fn donations(env: Env) -> u64 {
        env.storage().instance().get(&Key::Donations).unwrap_or(0)
    }
}


#[cfg(test)]
mod test;
