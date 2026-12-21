#![cfg(test)]
extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    auth::ContractContext,
    symbol_short,
    testutils::{Address as _, BytesN as _, Ledger},
    token::StellarAssetClient,
    vec, Address, BytesN, Env, IntoVal, Val,
};

const DAY: u64 = 24 * 60 * 60;

struct T<'a> {
    env: Env,
    w: CareWalletClient<'a>,
    token: Address,
    agent: SigningKey,
    approvers: [SigningKey; 3],
    clinic: Address,
    pharmacy: Address,
    doctor: Address,
}

fn key(n: u8) -> SigningKey {
    SigningKey::from_bytes(&[n; 32])
}

fn pk(env: &Env, k: &SigningKey) -> BytesN<32> {
    BytesN::from_array(env, &k.verifying_key().to_bytes())
}

fn signed(env: &Env, k: &SigningKey, payload: &BytesN<32>) -> Signed {
    Signed {
        public_key: pk(env, k),
        signature: BytesN::from_array(env, &k.sign(&payload.to_array()).to_bytes()),
    }
}

fn setup<'a>() -> T<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_800_000_000);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = sac.address();
    let institution = Address::generate(&env);
    let beneficiary = Address::generate(&env);
    let mut approvers = [key(11), key(12), key(13)];
    approvers.sort_by_key(|k| k.verifying_key().to_bytes());
    let approver_keys = vec![&env, pk(&env, &approvers[0]), pk(&env, &approvers[1]), pk(&env, &approvers[2])];
    let id = env.register(
        CareWallet,
        (institution, beneficiary, token.clone(), approver_keys, 2u32),
    );
    let w = CareWalletClient::new(&env, &id);
    StellarAssetClient::new(&env, &token).mint(&id, &10_000);

    let agent = key(1);
    let now = env.ledger().timestamp();
    w.grant_consent(&pk(&env, &agent), &1_000, &(now + 90 * DAY));

    let clinic = Address::generate(&env);
    let pharmacy = Address::generate(&env);
    let doctor = Address::generate(&env);
    w.set_payee(&clinic, &symbol_short!("consult"), &600, &false);
    w.set_payee(&pharmacy, &symbol_short!("pharmacy"), &800, &true);
    w.set_prescriber(&doctor, &true);
    T { env, w, token, agent, approvers, clinic, pharmacy, doctor }
}

fn transfer_ctx(t: &T, from: &Address, to: &Address, amount: i128) -> Context {
    Context::Contract(ContractContext {
        contract: t.token.clone(),
        fn_name: symbol_short!("transfer"),
        args: (from.clone(), to.clone(), amount).into_val(&t.env),
    })
}

fn pay_as(t: &T, sig: CareSig, to: &Address, amount: i128) -> Result<(), Error> {
    let payload = BytesN::random(&t.env);
    let sig = match sig {
        CareSig::Agent(_) => CareSig::Agent(signed(&t.env, &t.agent, &payload)),
        CareSig::Approvers(v) => {
            let mut out = Vec::new(&t.env);
            for s in v.iter() {
                let k = t.approvers.iter().find(|k| pk(&t.env, k) == s.public_key).unwrap();
                out.push_back(signed(&t.env, k, &payload));
            }
            CareSig::Approvers(out)
        }
    };
    let sig_val: Val = sig.into_val(&t.env);
    let ctx = vec![&t.env, transfer_ctx(t, &t.w.address, to, amount)];
    match t.env.try_invoke_contract_check_auth::<Error>(&t.w.address, &payload, sig_val, &ctx) {
        Ok(()) => Ok(()),
        Err(Ok(e)) => Err(e),
        Err(Err(_)) => panic!("host error"),
    }
}

fn agent(t: &T) -> CareSig {
    CareSig::Agent(signed(&t.env, &t.agent, &BytesN::from_array(&t.env, &[0; 32])))
}

fn approvers(t: &T, idx: &[usize]) -> CareSig {
    let mut v = Vec::new(&t.env);
    for i in idx {
        v.push_back(signed(&t.env, &t.approvers[*i], &BytesN::from_array(&t.env, &[0; 32])));
    }
    CareSig::Approvers(v)
}

#[test]
fn agent_pays_approved_clinic_within_caps() {
    let t = setup();
    assert_eq!(pay_as(&t, agent(&t), &t.clinic, 300), Ok(()));
    assert_eq!(t.w.spent_this_month(), 300);
    assert_eq!(pay_as(&t, agent(&t), &t.clinic, 301), Err(Error::PayeeCapExceeded));
}

#[test]
fn unknown_payee_is_refused() {
    let t = setup();
    let stranger = Address::generate(&t.env);
    assert_eq!(pay_as(&t, agent(&t), &stranger, 10), Err(Error::PayeeNotApproved));
    assert_eq!(t.w.would_allow(&stranger, &10), Error::PayeeNotApproved as u32);
}

#[test]
fn pharmacy_needs_a_valid_prescription() {
    let t = setup();
    assert_eq!(pay_as(&t, agent(&t), &t.pharmacy, 100), Err(Error::NoValidPrescription));
    let rx = BytesN::from_array(&t.env, &[5; 32]);
    let now = t.env.ledger().timestamp();
    t.w.add_prescription(&t.doctor, &rx, &250, &(now + 30 * DAY));
    assert_eq!(t.w.would_allow(&t.pharmacy, &100), 0);
    assert_eq!(pay_as(&t, agent(&t), &t.pharmacy, 100), Ok(()));
    assert_eq!(t.w.prescription(&rx).unwrap().remaining, 150);
    // more than what is left on the prescription
    assert_eq!(pay_as(&t, agent(&t), &t.pharmacy, 151), Err(Error::NoValidPrescription));
    // the prescription expires after 30 days
    t.env.ledger().with_mut(|l| l.timestamp = now + 31 * DAY);
    assert_eq!(pay_as(&t, agent(&t), &t.pharmacy, 10), Err(Error::NoValidPrescription));
}

#[test]
fn only_verified_prescribers_register_prescriptions() {
    let t = setup();
    let someone = Address::generate(&t.env);
    let now = t.env.ledger().timestamp();
    let rx = BytesN::from_array(&t.env, &[6; 32]);
    assert_eq!(t.w.try_add_prescription(&someone, &rx, &100, &(now + DAY)), Err(Ok(Error::NotPrescriber)));
    t.w.add_prescription(&t.doctor, &rx, &100, &(now + DAY));
    assert_eq!(t.w.try_add_prescription(&t.doctor, &rx, &100, &(now + DAY)), Err(Ok(Error::PrescriptionExists)));
}

#[test]
fn monthly_consent_cap_holds_across_payees() {
    let t = setup();
    let now = t.env.ledger().timestamp();
    t.w.add_prescription(&t.doctor, &BytesN::from_array(&t.env, &[7; 32]), &800, &(now + 30 * DAY));
    assert_eq!(pay_as(&t, agent(&t), &t.clinic, 600), Ok(()));
    assert_eq!(pay_as(&t, agent(&t), &t.pharmacy, 401), Err(Error::MonthlyCapExceeded));
    assert_eq!(pay_as(&t, agent(&t), &t.pharmacy, 400), Ok(()));
    // next month the counters restart
    t.env.ledger().with_mut(|l| l.timestamp = now + 31 * DAY);
    assert_eq!(pay_as(&t, agent(&t), &t.clinic, 600), Ok(()));
}

#[test]
fn revoked_or_expired_consent_stops_the_agent() {
    let t = setup();
    t.w.revoke_consent();
    assert_eq!(pay_as(&t, agent(&t), &t.clinic, 10), Err(Error::NoConsent));
    let now = t.env.ledger().timestamp();
    t.w.grant_consent(&pk(&t.env, &t.agent), &1_000, &(now + DAY));
    assert_eq!(pay_as(&t, agent(&t), &t.clinic, 10), Ok(()));
    t.env.ledger().with_mut(|l| l.timestamp = now + DAY);
    assert_eq!(pay_as(&t, agent(&t), &t.clinic, 10), Err(Error::ConsentExpired));
}

#[test]
fn another_key_cannot_act_as_the_agent() {
    let t = setup();
    let payload = BytesN::random(&t.env);
    let sig: Val = CareSig::Agent(signed(&t.env, &key(99), &payload)).into_val(&t.env);
    let ctx = vec![&t.env, transfer_ctx(&t, &t.w.address, &t.clinic, 10)];
    assert_eq!(
        t.env.try_invoke_contract_check_auth::<Error>(&t.w.address, &payload, sig, &ctx),
        Err(Ok(Error::WrongAgent))
    );
}

#[test]
fn agent_cannot_call_anything_but_a_transfer() {
    let t = setup();
    let payload = BytesN::random(&t.env);
    let sig: Val = CareSig::Agent(signed(&t.env, &t.agent, &payload)).into_val(&t.env);
    let ctx = vec![
        &t.env,
        Context::Contract(ContractContext {
            contract: t.w.address.clone(),
            fn_name: symbol_short!("withdraw"),
            args: (100i128,).into_val(&t.env),
        }),
    ];
    assert_eq!(
        t.env.try_invoke_contract_check_auth::<Error>(&t.w.address, &payload, sig, &ctx),
        Err(Ok(Error::NotAllowed))
    );
}

#[test]
fn exceptions_need_two_institution_approvers() {
    let t = setup();
    let hospital = Address::generate(&t.env);
    assert_eq!(pay_as(&t, approvers(&t, &[0]), &hospital, 5_000), Err(Error::NotEnoughApprovers));
    assert_eq!(pay_as(&t, approvers(&t, &[1, 0]), &hospital, 5_000), Err(Error::BadSignatureOrder));
    assert_eq!(pay_as(&t, approvers(&t, &[0, 2]), &hospital, 5_000), Ok(()));
}

#[test]
fn real_transfer_with_mocked_auth_moves_money() {
    let t = setup();
    let token = soroban_sdk::token::TokenClient::new(&t.env, &t.token);
    t.w.withdraw(&1_000);
    assert_eq!(token.balance(&t.w.address), 9_000);
}
