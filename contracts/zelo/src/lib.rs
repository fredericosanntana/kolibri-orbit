//! Zelo: a care fund where donations are split between care institutions by
//! a vote of the people who give, counted by this contract.
//!
//! - The contract never holds a balance. Every donation moves straight from
//!   the payer to the institutions in the same transaction.
//! - Each gift earns Zelos (a counter, not a token: they cannot be moved or
//!   sold). Zelos are voting power, never money.
//! - Voting runs in rounds. Supporters point their Zelos at institutions;
//!   anyone closes a round once its time is up, and the contract sets the new
//!   split: half equal between active institutions, half by votes.
//! - A payer can give on behalf of a supporter (`donate` with a separate
//!   `supporter`). That is how a Pix donation arrives through an inbox: the
//!   inbox pays, the person who paid the Pix gets the Zelos.
//! - Each institution anchors the hash of its monthly report; a period can be
//!   anchored only once.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Vec,
};

pub const BPS: u32 = 10_000;
pub const MAX_INSTITUTIONS: u32 = 12;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadConfig = 1,
    BelowMinimum = 2,
    UnknownInstitution = 3,
    InstitutionSuspended = 4,
    NoActiveInstitution = 5,
    AlreadyListed = 6,
    TooManyInstitutions = 7,
    RoundOver = 8,
    RoundStillOpen = 9,
    NoZelos = 10,
    AlreadyVoted = 11,
    BadWeights = 12,
    BadPeriod = 13,
    AlreadyAnchored = 14,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Institution {
    pub address: Address,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub number: u32,
    pub ends_at: u64,
    pub tally: Vec<i128>,
    pub voters: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub token: Address,
    /// Smallest gift, in token units (7 decimals).
    pub min_donation: i128,
    /// Zelos earned per whole token given.
    pub zelos_per_unit: i128,
    pub round_secs: u64,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Institutions,
    /// Current split in basis points, aligned with `Institutions`.
    Split,
    Round,
    Zelos(Address),
    LastVote(Address),
    Supporters,
    Donations,
    Given,
    Report(Address, u32),
}

#[contractevent(topics = ["donated"], data_format = "map")]
pub struct Donated {
    #[topic]
    pub supporter: Address,
    pub payer: Address,
    pub amount: i128,
    pub zelos: i128,
    pub round: u32,
    pub direct: bool,
}

#[contractevent(topics = ["part"], data_format = "map")]
pub struct Part {
    #[topic]
    pub institution: Address,
    pub amount: i128,
}

#[contractevent(topics = ["voted"], data_format = "map")]
pub struct Voted {
    #[topic]
    pub supporter: Address,
    pub round: u32,
    pub power: i128,
    pub weights: Vec<u32>,
}

#[contractevent(topics = ["round_closed"], data_format = "map")]
pub struct RoundClosed {
    pub round: u32,
    pub voters: u32,
    pub tally: Vec<i128>,
    pub split: Vec<u32>,
    pub next_ends_at: u64,
}

#[contractevent(topics = ["zelos_awarded"], data_format = "map")]
pub struct ZelosAwarded {
    #[topic]
    pub supporter: Address,
    pub amount: i128,
    pub reason: u32,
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

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/// Equal split between active institutions; the remainder goes to the first
/// active one.
pub fn equal_split(env: &Env, active: &Vec<bool>) -> Vec<u32> {
    let n = active.iter().filter(|a| *a).count() as u32;
    let mut out = Vec::new(env);
    let each = if n == 0 { 0 } else { BPS / n };
    let mut rest = if n == 0 { 0 } else { BPS - each * n };
    for a in active.iter() {
        if a {
            out.push_back(each + rest);
            rest = 0;
        } else {
            out.push_back(0);
        }
    }
    out
}

/// Splits `total` in proportion to `weights` (largest remainder, ties to the
/// lower index). Zero weights get zero.
fn proportional(env: &Env, weights: &Vec<i128>, total: u32) -> Vec<u32> {
    let sum: i128 = weights.iter().sum();
    let mut out = Vec::new(env);
    if sum == 0 {
        for _ in weights.iter() {
            out.push_back(0);
        }
        return out;
    }
    let mut given: u32 = 0;
    let mut rems: Vec<(i128, u32)> = Vec::new(env);
    for (i, w) in weights.iter().enumerate() {
        let num = w * total as i128;
        let q = (num / sum) as u32;
        out.push_back(q);
        given += q;
        if w > 0 {
            rems.push_back((num % sum, i as u32));
        }
    }
    let mut left = total - given;
    while left > 0 {
        // pick the largest remainder not yet used (ties to the lower index)
        let mut best: Option<(u32, i128, u32)> = None;
        for (pos, (r, i)) in rems.iter().enumerate() {
            match best {
                Some((_, br, bi)) if r < br || (r == br && i > bi) => {}
                _ => best = Some((pos as u32, r, i)),
            }
        }
        let (pos, _, i) = best.unwrap();
        out.set(i, out.get(i).unwrap() + 1);
        rems.remove(pos);
        left -= 1;
    }
    out
}

/// Half equal between active institutions, half by votes. With no votes the
/// whole split is equal.
pub fn vote_split(env: &Env, tally: &Vec<i128>, active: &Vec<bool>) -> Vec<u32> {
    let mut votes = Vec::new(env);
    for (t, a) in tally.iter().zip(active.iter()) {
        votes.push_back(if a { t } else { 0 });
    }
    let total: i128 = votes.iter().sum();
    let eq = equal_split(env, active);
    if total == 0 {
        return eq;
    }
    let half = BPS / 2;
    let mut eqw = Vec::new(env);
    for e in eq.iter() {
        eqw.push_back(e as i128);
    }
    let a = proportional(env, &eqw, half);
    let b = proportional(env, &votes, BPS - half);
    let mut out = Vec::new(env);
    for (x, y) in a.iter().zip(b.iter()) {
        out.push_back(x + y);
    }
    out
}

/// Drops suspended institutions from a split and scales the rest to 10 000.
pub fn renormalize(env: &Env, split: &Vec<u32>, active: &Vec<bool>) -> Vec<u32> {
    let mut kept = Vec::new(env);
    for (s, a) in split.iter().zip(active.iter()) {
        kept.push_back(if a { s as i128 } else { 0 });
    }
    if kept.iter().sum::<i128>() == 0 {
        return equal_split(env, active);
    }
    proportional(env, &kept, BPS)
}

/// Splits an amount by a table; the rounding dust goes to the largest share,
/// so exactly `amount` leaves the payer.
pub fn split_amount(env: &Env, amount: i128, split: &Vec<u32>) -> Vec<i128> {
    let mut parts = Vec::new(env);
    let mut given: i128 = 0;
    let mut top: u32 = 0;
    let mut top_bps: u32 = 0;
    for (i, b) in split.iter().enumerate() {
        let p = amount * b as i128 / BPS as i128;
        parts.push_back(p);
        given += p;
        if b > top_bps {
            top_bps = b;
            top = i as u32;
        }
    }
    let dust = amount - given;
    if dust > 0 && top_bps > 0 {
        parts.set(top, parts.get(top).unwrap() + dust);
    }
    parts
}

// ---------------------------------------------------------------------------

fn config(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}

fn institutions(env: &Env) -> Vec<Institution> {
    env.storage().instance().get(&Key::Institutions).unwrap_or(Vec::new(env))
}

fn active_flags(env: &Env, list: &Vec<Institution>) -> Vec<bool> {
    let mut out = Vec::new(env);
    for i in list.iter() {
        out.push_back(i.active);
    }
    out
}

fn index_of(list: &Vec<Institution>, who: &Address) -> Option<u32> {
    list.iter().position(|i| &i.address == who).map(|p| p as u32)
}

fn current_split(env: &Env) -> Vec<u32> {
    let list = institutions(env);
    let split: Vec<u32> = env.storage().instance().get(&Key::Split).unwrap_or(Vec::new(env));
    let flags = active_flags(env, &list);
    if split.len() != list.len() {
        return equal_split(env, &flags);
    }
    renormalize(env, &split, &flags)
}

fn zeros(env: &Env, n: u32) -> Vec<i128> {
    let mut v = Vec::new(env);
    for _ in 0..n {
        v.push_back(0);
    }
    v
}

#[contract]
pub struct Zelo;

#[contractimpl]
impl Zelo {
    pub fn __constructor(
        env: Env,
        admin: Address,
        token: Address,
        min_donation: i128,
        zelos_per_unit: i128,
        round_secs: u64,
    ) -> Result<(), Error> {
        if min_donation <= 0 || zelos_per_unit <= 0 || round_secs == 0 {
            return Err(Error::BadConfig);
        }
        let cfg = Config { admin, token, min_donation, zelos_per_unit, round_secs };
        env.storage().instance().set(&Key::Config, &cfg);
        let round = Round {
            number: 1,
            ends_at: env.ledger().timestamp() + round_secs,
            tally: Vec::new(&env),
            voters: 0,
        };
        env.storage().instance().set(&Key::Round, &round);
        Ok(())
    }

    /// Admin lists an institution (in production the admin is a multisig).
    pub fn add_institution(env: Env, institution: Address) -> Result<(), Error> {
        config(&env).admin.require_auth();
        let mut list = institutions(&env);
        if index_of(&list, &institution).is_some() {
            return Err(Error::AlreadyListed);
        }
        if list.len() >= MAX_INSTITUTIONS {
            return Err(Error::TooManyInstitutions);
        }
        list.push_back(Institution { address: institution.clone(), active: true });
        env.storage().instance().set(&Key::Institutions, &list);
        // A new institution starts from an equal split until the next round.
        let flags = active_flags(&env, &list);
        env.storage().instance().set(&Key::Split, &equal_split(&env, &flags));
        let mut round: Round = env.storage().instance().get(&Key::Round).unwrap();
        while round.tally.len() < list.len() {
            round.tally.push_back(0);
        }
        env.storage().instance().set(&Key::Round, &round);
        InstitutionChanged { institution, active: true }.publish(&env);
        Ok(())
    }

    /// Suspends or reactivates an institution. Suspended institutions get
    /// nothing and cannot receive votes.
    pub fn set_active(env: Env, institution: Address, active: bool) -> Result<(), Error> {
        config(&env).admin.require_auth();
        let mut list = institutions(&env);
        let i = index_of(&list, &institution).ok_or(Error::UnknownInstitution)?;
        list.set(i, Institution { address: institution.clone(), active });
        env.storage().instance().set(&Key::Institutions, &list);
        InstitutionChanged { institution, active }.publish(&env);
        Ok(())
    }

    /// Gives `amount` from `payer`. The `supporter` earns the Zelos (usually
    /// the payer; an inbox passes the person who paid the Pix). With `to` set
    /// the whole gift goes to that institution; otherwise it is split by the
    /// current table.
    pub fn donate(
        env: Env,
        payer: Address,
        supporter: Address,
        amount: i128,
        to: Option<Address>,
    ) -> Result<i128, Error> {
        payer.require_auth();
        let cfg = config(&env);
        if amount < cfg.min_donation {
            return Err(Error::BelowMinimum);
        }
        let list = institutions(&env);
        let tk = token::Client::new(&env, &cfg.token);
        let direct = to.is_some();
        if let Some(inst) = to {
            let i = index_of(&list, &inst).ok_or(Error::UnknownInstitution)?;
            if !list.get(i).unwrap().active {
                return Err(Error::InstitutionSuspended);
            }
            tk.transfer(&payer, &inst, &amount);
            Part { institution: inst, amount }.publish(&env);
        } else {
            let split = current_split(&env);
            if split.iter().all(|b| b == 0) {
                return Err(Error::NoActiveInstitution);
            }
            let parts = split_amount(&env, amount, &split);
            for (inst, part) in list.iter().zip(parts.iter()) {
                if part > 0 {
                    tk.transfer(&payer, &inst.address, &part);
                    Part { institution: inst.address.clone(), amount: part }.publish(&env);
                }
            }
        }

        let zelos = amount * cfg.zelos_per_unit / 10_000_000;
        let key = Key::Zelos(supporter.clone());
        let had: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if had == 0 && zelos > 0 {
            let n: u32 = env.storage().instance().get(&Key::Supporters).unwrap_or(0);
            env.storage().instance().set(&Key::Supporters, &(n + 1));
        }
        env.storage().persistent().set(&key, &(had + zelos));
        let d: u32 = env.storage().instance().get(&Key::Donations).unwrap_or(0);
        env.storage().instance().set(&Key::Donations, &(d + 1));
        let g: i128 = env.storage().instance().get(&Key::Given).unwrap_or(0);
        env.storage().instance().set(&Key::Given, &(g + amount));
        let round: Round = env.storage().instance().get(&Key::Round).unwrap();
        Donated { supporter, payer, amount, zelos, round: round.number, direct }.publish(&env);
        Ok(zelos)
    }

    /// What `donate(amount, None)` would send to each institution now. An
    /// inbox uses it to authorize exactly those transfers.
    pub fn preview(env: Env, amount: i128) -> Vec<(Address, i128)> {
        let list = institutions(&env);
        let parts = split_amount(&env, amount, &current_split(&env));
        let mut out = Vec::new(&env);
        for (inst, part) in list.iter().zip(parts.iter()) {
            if part > 0 {
                out.push_back((inst.address, part));
            }
        }
        out
    }

    /// Admin awards Zelos for actions that are not gifts (for example
    /// volunteering), with a reason code. Never money.
    pub fn award_zelos(env: Env, supporter: Address, amount: i128, reason: u32) -> Result<(), Error> {
        config(&env).admin.require_auth();
        if amount <= 0 {
            return Err(Error::BadConfig);
        }
        let key = Key::Zelos(supporter.clone());
        let had: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if had == 0 {
            let n: u32 = env.storage().instance().get(&Key::Supporters).unwrap_or(0);
            env.storage().instance().set(&Key::Supporters, &(n + 1));
        }
        env.storage().persistent().set(&key, &(had + amount));
        ZelosAwarded { supporter, amount, reason }.publish(&env);
        Ok(())
    }

    /// Points the supporter's Zelos at institutions for the current round.
    /// `weights` in basis points, aligned with `institutions()`, summing to
    /// 10 000. One vote per round; Zelos are not spent.
    pub fn vote(env: Env, supporter: Address, weights: Vec<u32>) -> Result<(), Error> {
        supporter.require_auth();
        let mut round: Round = env.storage().instance().get(&Key::Round).unwrap();
        if env.ledger().timestamp() >= round.ends_at {
            return Err(Error::RoundOver);
        }
        let power: i128 = env.storage().persistent().get(&Key::Zelos(supporter.clone())).unwrap_or(0);
        if power <= 0 {
            return Err(Error::NoZelos);
        }
        let last: u32 = env.storage().persistent().get(&Key::LastVote(supporter.clone())).unwrap_or(0);
        if last == round.number {
            return Err(Error::AlreadyVoted);
        }
        let list = institutions(&env);
        if weights.len() != list.len() || weights.iter().sum::<u32>() != BPS {
            return Err(Error::BadWeights);
        }
        while round.tally.len() < list.len() {
            round.tally.push_back(0);
        }
        for (i, w) in weights.iter().enumerate() {
            if w == 0 {
                continue;
            }
            if !list.get(i as u32).unwrap().active {
                return Err(Error::InstitutionSuspended);
            }
            let add = power * w as i128 / BPS as i128;
            round.tally.set(i as u32, round.tally.get(i as u32).unwrap() + add);
        }
        round.voters += 1;
        env.storage().instance().set(&Key::Round, &round);
        env.storage().persistent().set(&Key::LastVote(supporter.clone()), &round.number);
        Voted { supporter, round: round.number, power, weights }.publish(&env);
        Ok(())
    }

    /// Closes the round once its time is up, sets the new split from the
    /// votes (half equal, half by vote) and opens the next round. Anyone can
    /// call it.
    pub fn close_round(env: Env) -> Result<Vec<u32>, Error> {
        let round: Round = env.storage().instance().get(&Key::Round).unwrap();
        let now = env.ledger().timestamp();
        if now < round.ends_at {
            return Err(Error::RoundStillOpen);
        }
        let list = institutions(&env);
        let flags = active_flags(&env, &list);
        let mut tally = round.tally.clone();
        while tally.len() < list.len() {
            tally.push_back(0);
        }
        let split = vote_split(&env, &tally, &flags);
        env.storage().instance().set(&Key::Split, &split);
        let cfg = config(&env);
        let next = Round {
            number: round.number + 1,
            ends_at: now + cfg.round_secs,
            tally: zeros(&env, list.len()),
            voters: 0,
        };
        env.storage().instance().set(&Key::Round, &next);
        RoundClosed {
            round: round.number,
            voters: round.voters,
            tally,
            split: split.clone(),
            next_ends_at: next.ends_at,
        }
        .publish(&env);
        Ok(split)
    }

    /// An institution anchors the hash of its monthly report (yyyymm). Once
    /// anchored, a period cannot be rewritten.
    pub fn anchor_report(env: Env, institution: Address, period: u32, hash: BytesN<32>) -> Result<(), Error> {
        institution.require_auth();
        if index_of(&institutions(&env), &institution).is_none() {
            return Err(Error::UnknownInstitution);
        }
        let month = period % 100;
        if !(200_001..=999_912).contains(&period) || !(1..=12).contains(&month) {
            return Err(Error::BadPeriod);
        }
        let key = Key::Report(institution.clone(), period);
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyAnchored);
        }
        env.storage().persistent().set(&key, &hash);
        ReportAnchored { institution, period, hash }.publish(&env);
        Ok(())
    }

    // ----- views -----

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    pub fn institutions(env: Env) -> Vec<Institution> {
        institutions(&env)
    }

    pub fn split(env: Env) -> Vec<u32> {
        current_split(&env)
    }

    pub fn round(env: Env) -> Round {
        env.storage().instance().get(&Key::Round).unwrap()
    }

    pub fn zelos(env: Env, supporter: Address) -> i128 {
        env.storage().persistent().get(&Key::Zelos(supporter)).unwrap_or(0)
    }

    pub fn voted_in(env: Env, supporter: Address) -> u32 {
        env.storage().persistent().get(&Key::LastVote(supporter)).unwrap_or(0)
    }

    /// (donations, total given, supporters)
    pub fn totals(env: Env) -> (u32, i128, u32) {
        (
            env.storage().instance().get(&Key::Donations).unwrap_or(0),
            env.storage().instance().get(&Key::Given).unwrap_or(0),
            env.storage().instance().get(&Key::Supporters).unwrap_or(0),
        )
    }

    pub fn report(env: Env, institution: Address, period: u32) -> Option<BytesN<32>> {
        env.storage().persistent().get(&Key::Report(institution, period))
    }
}

#[cfg(test)]
mod test;
