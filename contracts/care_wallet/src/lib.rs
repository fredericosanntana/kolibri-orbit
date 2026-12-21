//! Care wallet: a smart account that holds one beneficiary's care budget.
//!
//! The institution (a foundation or patient association) funds it and sets
//! who may be paid. The patient gives a care agent a scoped, revocable
//! consent: a monthly cap, an expiry, and nothing else. The agent's key can
//! only authorize token transfers that pass every rule below, so a standard
//! x402 payment signed by the agent is accepted or refused by the contract
//! itself, not by trust in the agent:
//!
//! * the payee is on the institution's list, within its own monthly cap;
//! * the month's total stays under the patient's consent cap;
//! * pharmacy payees need an active prescription with enough remaining value
//!   (registered by a verified prescriber, never with any health data:
//!   only an opaque hash, a value ceiling and an expiry);
//! * anything outside those rules needs two institution approvers.
//!
//! No personal or health data is stored: addresses, amounts, categories,
//! hashes and dates only.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, token, Address, BytesN, Env, Symbol, TryIntoVal, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NoConsent = 1,
    ConsentExpired = 2,
    WrongAgent = 3,
    NotAllowed = 4,
    PayeeNotApproved = 5,
    PayeeCapExceeded = 6,
    MonthlyCapExceeded = 7,
    NoValidPrescription = 8,
    NotEnoughApprovers = 9,
    UnknownApprover = 10,
    BadSignatureOrder = 11,
    BadAmount = 12,
    NotPrescriber = 13,
    BadConfig = 14,
    PrescriptionExists = 15,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signed {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// How a payment from this wallet is authorized.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CareSig {
    /// The patient's care agent, inside the consent and the program rules.
    Agent(Signed),
    /// An exception signed by institution approvers (sorted by key).
    Approvers(Vec<Signed>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Consent {
    pub agent: BytesN<32>,
    pub monthly_cap: i128,
    pub expires_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payee {
    /// consult, therapy, exam, pharmacy, legal...
    pub category: Symbol,
    pub monthly_cap: i128,
    pub needs_prescription: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Prescription {
    pub prescriber: Address,
    pub remaining: i128,
    pub expires_at: u64,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Institution,
    Beneficiary,
    Token,
    Approvers,
    Threshold,
    Consent,
    Payee(Address),
    Prescriber(Address),
    Rx(BytesN<32>),
    RxList,
    Spent(u64),
    PayeeSpent(Address, u64),
}

#[contractevent(topics = ["care_paid"])]
pub struct CarePaid {
    #[topic]
    pub payee: Address,
    pub category: Symbol,
    pub amount: i128,
    pub month: u64,
    pub exception: bool,
}

#[contractevent(topics = ["consent"])]
pub struct ConsentChanged {
    pub agent: BytesN<32>,
    pub monthly_cap: i128,
    pub expires_at: u64,
    pub active: bool,
}

#[contractevent(topics = ["prescription"])]
pub struct PrescriptionAdded {
    #[topic]
    pub prescriber: Address,
    pub rx_hash: BytesN<32>,
    pub max_amount: i128,
    pub expires_at: u64,
}

const TRANSFER: Symbol = symbol_short!("transfer");
const MONTH_SECS: u64 = 30 * 24 * 60 * 60;

#[contract]
pub struct CareWallet;

fn month(env: &Env) -> u64 {
    env.ledger().timestamp() / MONTH_SECS
}

fn institution(env: &Env) -> Address {
    env.storage().instance().get(&Key::Institution).unwrap()
}

fn verify(env: &Env, payload: &Hash<32>, s: &Signed) {
    env.crypto()
        .ed25519_verify(&s.public_key, &payload.clone().into(), &s.signature);
}

/// Extract (to, amount) from a transfer of our token out of this wallet.
fn as_transfer(env: &Env, ctx: &Context) -> Result<(Address, i128), Error> {
    let c = match ctx {
        Context::Contract(c) => c,
        _ => return Err(Error::NotAllowed),
    };
    let token: Address = env.storage().instance().get(&Key::Token).unwrap();
    if c.contract != token || c.fn_name != TRANSFER || c.args.len() != 3 {
        return Err(Error::NotAllowed);
    }
    let from: Address = c.args.get(0).unwrap().try_into_val(env).map_err(|_| Error::NotAllowed)?;
    if from != env.current_contract_address() {
        return Err(Error::NotAllowed);
    }
    let to: Address = c.args.get(1).unwrap().try_into_val(env).map_err(|_| Error::NotAllowed)?;
    let amount: i128 = c.args.get(2).unwrap().try_into_val(env).map_err(|_| Error::NotAllowed)?;
    if amount <= 0 {
        return Err(Error::BadAmount);
    }
    Ok((to, amount))
}

/// Take `amount` from the active prescriptions, soonest expiry first.
fn consume_prescriptions(env: &Env, amount: i128) -> Result<(), Error> {
    let now = env.ledger().timestamp();
    let list: Vec<BytesN<32>> = env.storage().instance().get(&Key::RxList).unwrap_or(Vec::new(env));
    let mut pending: Vec<(u64, BytesN<32>, Prescription)> = Vec::new(env);
    let mut available: i128 = 0;
    for h in list.iter() {
        let rx: Prescription = env.storage().persistent().get(&Key::Rx(h.clone())).unwrap();
        if rx.expires_at > now && rx.remaining > 0 {
            available += rx.remaining;
            // insertion sort by expiry, lists are tiny
            let mut i = 0;
            while i < pending.len() && pending.get_unchecked(i).0 <= rx.expires_at {
                i += 1;
            }
            pending.insert(i, (rx.expires_at, h, rx));
        }
    }
    if available < amount {
        return Err(Error::NoValidPrescription);
    }
    let mut left = amount;
    for (_, h, mut rx) in pending.iter() {
        if left == 0 {
            break;
        }
        let take = if rx.remaining < left { rx.remaining } else { left };
        rx.remaining -= take;
        left -= take;
        env.storage().persistent().set(&Key::Rx(h), &rx);
    }
    Ok(())
}

fn record(env: &Env, to: &Address, category: Symbol, amount: i128, exception: bool) {
    let m = month(env);
    let spent: i128 = env.storage().persistent().get(&Key::Spent(m)).unwrap_or(0);
    env.storage().persistent().set(&Key::Spent(m), &(spent + amount));
    let ps: i128 = env.storage().persistent().get(&Key::PayeeSpent(to.clone(), m)).unwrap_or(0);
    env.storage().persistent().set(&Key::PayeeSpent(to.clone(), m), &(ps + amount));
    // Routine agent payments are already public as the token's own transfer
    // event, and x402 facilitators accept only that one event in the payment
    // simulation. Exceptions get an extra event so anyone can audit them.
    if exception {
        CarePaid { payee: to.clone(), category, amount, month: m, exception }.publish(env);
    }
}

fn check_agent_payment(env: &Env, consent: &Consent, to: &Address, amount: i128) -> Result<Symbol, Error> {
    let payee: Payee = env
        .storage()
        .persistent()
        .get(&Key::Payee(to.clone()))
        .ok_or(Error::PayeeNotApproved)?;
    let m = month(env);
    let spent: i128 = env.storage().persistent().get(&Key::Spent(m)).unwrap_or(0);
    if spent + amount > consent.monthly_cap {
        return Err(Error::MonthlyCapExceeded);
    }
    let ps: i128 = env.storage().persistent().get(&Key::PayeeSpent(to.clone(), m)).unwrap_or(0);
    if ps + amount > payee.monthly_cap {
        return Err(Error::PayeeCapExceeded);
    }
    if payee.needs_prescription {
        consume_prescriptions(env, amount)?;
    }
    Ok(payee.category)
}

#[contractimpl]
impl CareWallet {
    /// `institution` funds and administers the wallet; `beneficiary` is the
    /// patient, the only one who can grant or revoke consent to an agent.
    pub fn __constructor(
        env: Env,
        institution: Address,
        beneficiary: Address,
        token: Address,
        approvers: Vec<BytesN<32>>,
        threshold: u32,
    ) -> Result<(), Error> {
        if threshold < 2 || threshold > approvers.len() {
            return Err(Error::BadConfig);
        }
        let st = env.storage().instance();
        st.set(&Key::Institution, &institution);
        st.set(&Key::Beneficiary, &beneficiary);
        st.set(&Key::Token, &token);
        st.set(&Key::Approvers, &approvers);
        st.set(&Key::Threshold, &threshold);
        Ok(())
    }

    // ---- patient ----

    pub fn grant_consent(env: Env, agent: BytesN<32>, monthly_cap: i128, expires_at: u64) -> Result<(), Error> {
        let b: Address = env.storage().instance().get(&Key::Beneficiary).unwrap();
        b.require_auth();
        if monthly_cap <= 0 || expires_at <= env.ledger().timestamp() {
            return Err(Error::BadConfig);
        }
        let c = Consent { agent: agent.clone(), monthly_cap, expires_at };
        env.storage().instance().set(&Key::Consent, &c);
        ConsentChanged { agent, monthly_cap, expires_at, active: true }.publish(&env);
        Ok(())
    }

    pub fn revoke_consent(env: Env) -> Result<(), Error> {
        let b: Address = env.storage().instance().get(&Key::Beneficiary).unwrap();
        b.require_auth();
        let c: Consent = env.storage().instance().get(&Key::Consent).ok_or(Error::NoConsent)?;
        env.storage().instance().remove(&Key::Consent);
        ConsentChanged { agent: c.agent, monthly_cap: 0, expires_at: 0, active: false }.publish(&env);
        Ok(())
    }

    // ---- institution ----

    pub fn set_payee(env: Env, payee: Address, category: Symbol, monthly_cap: i128, needs_prescription: bool) {
        institution(&env).require_auth();
        env.storage()
            .persistent()
            .set(&Key::Payee(payee), &Payee { category, monthly_cap, needs_prescription });
    }

    pub fn remove_payee(env: Env, payee: Address) {
        institution(&env).require_auth();
        env.storage().persistent().remove(&Key::Payee(payee));
    }

    /// Prescribers are verified professionals (registry checked off-chain by
    /// the institution, e.g. CRM/CRO numbers).
    pub fn set_prescriber(env: Env, prescriber: Address, allowed: bool) {
        institution(&env).require_auth();
        if allowed {
            env.storage().persistent().set(&Key::Prescriber(prescriber), &());
        } else {
            env.storage().persistent().remove(&Key::Prescriber(prescriber));
        }
    }

    /// Give the money back to the institution (end of program, suspension).
    pub fn withdraw(env: Env, amount: i128) {
        let inst = institution(&env);
        inst.require_auth();
        let token: Address = env.storage().instance().get(&Key::Token).unwrap();
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &inst, &amount);
    }

    // ---- prescriber ----

    /// Register a prescription: an opaque hash of the signed document kept in
    /// the patient's vault, the most it can cost, and when it stops being valid.
    pub fn add_prescription(
        env: Env,
        prescriber: Address,
        rx_hash: BytesN<32>,
        max_amount: i128,
        expires_at: u64,
    ) -> Result<(), Error> {
        prescriber.require_auth();
        if !env.storage().persistent().has(&Key::Prescriber(prescriber.clone())) {
            return Err(Error::NotPrescriber);
        }
        if max_amount <= 0 || expires_at <= env.ledger().timestamp() {
            return Err(Error::BadConfig);
        }
        if env.storage().persistent().has(&Key::Rx(rx_hash.clone())) {
            return Err(Error::PrescriptionExists);
        }
        env.storage().persistent().set(
            &Key::Rx(rx_hash.clone()),
            &Prescription { prescriber: prescriber.clone(), remaining: max_amount, expires_at },
        );
        let mut list: Vec<BytesN<32>> = env.storage().instance().get(&Key::RxList).unwrap_or(Vec::new(&env));
        list.push_back(rx_hash.clone());
        env.storage().instance().set(&Key::RxList, &list);
        PrescriptionAdded { prescriber, rx_hash, max_amount, expires_at }.publish(&env);
        Ok(())
    }

    // ---- views ----

    pub fn consent(env: Env) -> Option<Consent> {
        env.storage().instance().get(&Key::Consent)
    }

    pub fn payee(env: Env, payee: Address) -> Option<Payee> {
        env.storage().persistent().get(&Key::Payee(payee))
    }

    pub fn prescription(env: Env, rx_hash: BytesN<32>) -> Option<Prescription> {
        env.storage().persistent().get(&Key::Rx(rx_hash))
    }

    pub fn spent_this_month(env: Env) -> i128 {
        env.storage().persistent().get(&Key::Spent(month(&env))).unwrap_or(0)
    }

    pub fn institution(env: Env) -> Address {
        institution(&env)
    }

    pub fn beneficiary(env: Env) -> Address {
        env.storage().instance().get(&Key::Beneficiary).unwrap()
    }

    /// Dry-run of the agent rules, so an agent (or the shop) can explain a
    /// refusal before asking for a signature. Returns 0 when it would pass.
    pub fn would_allow(env: Env, to: Address, amount: i128) -> u32 {
        let consent: Option<Consent> = env.storage().instance().get(&Key::Consent);
        let c = match consent {
            Some(c) => c,
            None => return Error::NoConsent as u32,
        };
        if env.ledger().timestamp() >= c.expires_at {
            return Error::ConsentExpired as u32;
        }
        let payee: Option<Payee> = env.storage().persistent().get(&Key::Payee(to.clone()));
        let p = match payee {
            Some(p) => p,
            None => return Error::PayeeNotApproved as u32,
        };
        let m = month(&env);
        let spent: i128 = env.storage().persistent().get(&Key::Spent(m)).unwrap_or(0);
        if spent + amount > c.monthly_cap {
            return Error::MonthlyCapExceeded as u32;
        }
        let ps: i128 = env.storage().persistent().get(&Key::PayeeSpent(to, m)).unwrap_or(0);
        if ps + amount > p.monthly_cap {
            return Error::PayeeCapExceeded as u32;
        }
        if p.needs_prescription {
            let now = env.ledger().timestamp();
            let list: Vec<BytesN<32>> = env.storage().instance().get(&Key::RxList).unwrap_or(Vec::new(&env));
            let mut available: i128 = 0;
            for h in list.iter() {
                let rx: Prescription = env.storage().persistent().get(&Key::Rx(h)).unwrap();
                if rx.expires_at > now {
                    available += rx.remaining;
                }
            }
            if available < amount {
                return Error::NoValidPrescription as u32;
            }
        }
        0
    }
}

#[contractimpl(contracttrait)]
impl CustomAccountInterface for CareWallet {
    type Signature = CareSig;
    type Error = Error;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: CareSig,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        match signature {
            CareSig::Agent(s) => {
                let consent: Consent = env.storage().instance().get(&Key::Consent).ok_or(Error::NoConsent)?;
                if s.public_key != consent.agent {
                    return Err(Error::WrongAgent);
                }
                if env.ledger().timestamp() >= consent.expires_at {
                    return Err(Error::ConsentExpired);
                }
                verify(&env, &signature_payload, &s);
                // Every context must be a transfer of our token, within rules.
                for ctx in auth_contexts.iter() {
                    let (to, amount) = as_transfer(&env, &ctx)?;
                    let category = check_agent_payment(&env, &consent, &to, amount)?;
                    record(&env, &to, category, amount, false);
                }
                Ok(())
            }
            CareSig::Approvers(sigs) => {
                let approvers: Vec<BytesN<32>> = env.storage().instance().get(&Key::Approvers).unwrap();
                let threshold: u32 = env.storage().instance().get(&Key::Threshold).unwrap();
                if sigs.len() < threshold {
                    return Err(Error::NotEnoughApprovers);
                }
                for i in 0..sigs.len() {
                    let s = sigs.get_unchecked(i);
                    if i > 0 && sigs.get_unchecked(i - 1).public_key >= s.public_key {
                        return Err(Error::BadSignatureOrder);
                    }
                    if !approvers.contains(&s.public_key) {
                        return Err(Error::UnknownApprover);
                    }
                    verify(&env, &signature_payload, &s);
                }
                // Approvers may authorize any transfer of the care token (an
                // exception), and nothing else: never the wallet's own admin.
                for ctx in auth_contexts.iter() {
                    let (to, amount) = as_transfer(&env, &ctx)?;
                    let category = env
                        .storage()
                        .persistent()
                        .get::<_, Payee>(&Key::Payee(to.clone()))
                        .map(|p| p.category)
                        .unwrap_or(symbol_short!("other"));
                    record(&env, &to, category, amount, true);
                }
                Ok(())
            }
        }
    }
}


#[cfg(test)]
mod test;
