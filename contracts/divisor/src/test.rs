#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env,
};

struct Setup<'a> {
    env: Env,
    divisor: DivisorClient<'a>,
    token: TokenClient<'a>,
    council: Vec<Address>,
    a: Address,
    b: Address,
    donor: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token_id = sac.address();
    let council = vec![&env, Address::generate(&env), Address::generate(&env), Address::generate(&env)];
    let id = env.register(Divisor, (council.clone(), 2u32, 3600u64, token_id.clone()));
    let divisor = DivisorClient::new(&env, &id);
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    let two = vec![&env, council.get(0).unwrap(), council.get(1).unwrap()];
    divisor.add_institution(&two, &a);
    divisor.add_institution(&two, &b);
    let donor = Address::generate(&env);
    StellarAssetClient::new(&env, &token_id).mint(&donor, &1_000_000_000);
    let token = TokenClient::new(&env, &token_id);
    Setup { env, divisor, token, council, a, b, donor }
}

fn two(s: &Setup) -> Vec<Address> {
    vec![&s.env, s.council.get(0).unwrap(), s.council.get(1).unwrap()]
}

#[test]
fn equal_split_before_any_vote() {
    let s = setup();
    s.divisor.donate(&s.donor, &1001, &None);
    assert_eq!(s.token.balance(&s.a), 500);
    assert_eq!(s.token.balance(&s.b), 501);
    assert_eq!(s.token.balance(&s.divisor.address), 0);
}

#[test]
fn table_needs_quorum_and_waiting_period() {
    let s = setup();
    let shares = vec![
        &s.env,
        Share { institution: s.a.clone(), bps: 5500 },
        Share { institution: s.b.clone(), bps: 4500 },
    ];
    let vote = BytesN::from_array(&s.env, &[7; 32]);
    let one = vec![&s.env, s.council.get(0).unwrap()];
    assert_eq!(s.divisor.try_propose_table(&one, &shares, &vote), Err(Ok(Error::NotEnoughCouncil)));
    let outsider = vec![&s.env, s.council.get(0).unwrap(), Address::generate(&s.env)];
    assert_eq!(s.divisor.try_propose_table(&outsider, &shares, &vote), Err(Ok(Error::NotCouncil)));
    let dup = vec![&s.env, s.council.get(0).unwrap(), s.council.get(0).unwrap()];
    assert_eq!(s.divisor.try_propose_table(&dup, &shares, &vote), Err(Ok(Error::DuplicateSigner)));

    s.divisor.propose_table(&two(&s), &shares, &vote);
    assert_eq!(s.divisor.try_apply_table(), Err(Ok(Error::TooEarly)));
    s.env.ledger().with_mut(|l| l.timestamp += 3600);
    assert_eq!(s.divisor.apply_table(), 1);
    assert_eq!(s.divisor.table().unwrap().vote_hash, vote);

    s.divisor.donate(&s.donor, &100_0000000, &None);
    assert_eq!(s.token.balance(&s.a), 55_0000000);
    assert_eq!(s.token.balance(&s.b), 45_0000000);
    assert_eq!(s.token.balance(&s.divisor.address), 0);
}

#[test]
fn table_must_sum_to_100_percent_and_use_known_institutions() {
    let s = setup();
    let vote = BytesN::from_array(&s.env, &[1; 32]);
    let bad = vec![&s.env, Share { institution: s.a.clone(), bps: 9000 }];
    assert_eq!(s.divisor.try_propose_table(&two(&s), &bad, &vote), Err(Ok(Error::BadTable)));
    let stranger = vec![&s.env, Share { institution: Address::generate(&s.env), bps: 10000 }];
    assert_eq!(s.divisor.try_propose_table(&two(&s), &stranger, &vote), Err(Ok(Error::UnknownInstitution)));
}

#[test]
fn directed_donation_goes_whole() {
    let s = setup();
    s.divisor.donate(&s.donor, &250, &Some(s.b.clone()));
    assert_eq!(s.token.balance(&s.b), 250);
    assert_eq!(s.token.balance(&s.a), 0);
    let stranger = Address::generate(&s.env);
    assert_eq!(s.divisor.try_donate(&s.donor, &1, &Some(stranger)), Err(Ok(Error::UnknownInstitution)));
    assert_eq!(s.divisor.try_donate(&s.donor, &0, &None), Err(Ok(Error::BadAmount)));
}

#[test]
fn suspended_institution_share_goes_to_the_others() {
    let s = setup();
    let c = Address::generate(&s.env);
    s.divisor.add_institution(&two(&s), &c);
    let shares = vec![
        &s.env,
        Share { institution: s.a.clone(), bps: 5000 },
        Share { institution: s.b.clone(), bps: 3000 },
        Share { institution: c.clone(), bps: 2000 },
    ];
    s.divisor.propose_table(&two(&s), &shares, &BytesN::from_array(&s.env, &[2; 32]));
    s.env.ledger().with_mut(|l| l.timestamp += 3600);
    s.divisor.apply_table();
    s.divisor.suspend_institution(&two(&s), &c);
    s.divisor.donate(&s.donor, &800, &None);
    assert_eq!(s.token.balance(&c), 0);
    assert_eq!(s.token.balance(&s.a), 500);
    assert_eq!(s.token.balance(&s.b), 300);
    assert_eq!(s.divisor.try_donate(&s.donor, &5, &Some(c)), Err(Ok(Error::UnknownInstitution)));
}

#[test]
fn report_hash_is_anchored_once() {
    let s = setup();
    let h = BytesN::from_array(&s.env, &[9; 32]);
    s.divisor.anchor_report(&s.a, &202612, &h);
    assert_eq!(s.divisor.report(&s.a, &202612), Some(h.clone()));
    assert_eq!(s.divisor.try_anchor_report(&s.a, &202612, &h), Err(Ok(Error::AlreadyAnchored)));
    let stranger = Address::generate(&s.env);
    assert_eq!(s.divisor.try_anchor_report(&stranger, &202612, &h), Err(Ok(Error::UnknownInstitution)));
}
