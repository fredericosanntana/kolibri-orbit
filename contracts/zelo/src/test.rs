#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env,
};

const USD: i128 = 10_000_000;

struct Setup<'a> {
    env: Env,
    zelo: ZeloClient<'a>,
    token: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    a: Address,
    b: Address,
    c: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(issuer).address();
    // minimum 5 USD, 10 Zelos per dollar, rounds of one hour
    let id = env.register(Zelo, (admin, token_id.clone(), 5 * USD, 10i128, 3600u64));
    let zelo = ZeloClient::new(&env, &id);
    let (a, b, c) = (Address::generate(&env), Address::generate(&env), Address::generate(&env));
    zelo.add_institution(&a);
    zelo.add_institution(&b);
    zelo.add_institution(&c);
    Setup {
        token: TokenClient::new(&env, &token_id),
        sac: StellarAssetClient::new(&env, &token_id),
        env,
        zelo,
        a,
        b,
        c,
    }
}

fn donor(s: &Setup, amount: i128) -> Address {
    let d = Address::generate(&s.env);
    s.sac.mint(&d, &amount);
    d
}

#[test]
fn equal_split_and_zelos_before_any_vote() {
    let s = setup();
    let d = donor(&s, 100 * USD);
    let z = s.zelo.donate(&d, &d, &(30 * USD), &None);
    assert_eq!(z, 300);
    // 3334 / 3333 / 3333 bps, dust to the largest share
    assert_eq!(s.token.balance(&s.a), 100_020_000);
    assert_eq!(s.token.balance(&s.a) + s.token.balance(&s.b) + s.token.balance(&s.c), 30 * USD);
    assert_eq!(s.token.balance(&s.zelo.address), 0);
    assert_eq!(s.zelo.zelos(&d), 300);
    assert_eq!(s.zelo.totals(), (1, 30 * USD, 1));
}

#[test]
fn minimum_gift_is_enforced() {
    let s = setup();
    let d = donor(&s, 100 * USD);
    assert_eq!(s.zelo.try_donate(&d, &d, &(4 * USD), &None), Err(Ok(Error::BelowMinimum)));
}

#[test]
fn vote_sets_half_equal_half_vote_split() {
    let s = setup();
    let ana = donor(&s, 100 * USD);
    let ben = donor(&s, 100 * USD);
    s.zelo.donate(&ana, &ana, &(60 * USD), &None); // 600 Zelos
    s.zelo.donate(&ben, &ben, &(20 * USD), &None); // 200 Zelos
    s.zelo.vote(&ana, &vec![&s.env, 10_000, 0, 0]);
    s.zelo.vote(&ben, &vec![&s.env, 0, 10_000, 0]);
    assert_eq!(s.zelo.try_vote(&ana, &vec![&s.env, 10_000, 0, 0]), Err(Ok(Error::AlreadyVoted)));
    assert_eq!(s.zelo.try_close_round(), Err(Ok(Error::RoundStillOpen)));

    s.env.ledger().with_mut(|l| l.timestamp += 3600);
    assert_eq!(s.zelo.try_vote(&ben, &vec![&s.env, 0, 10_000, 0]), Err(Ok(Error::RoundOver)));
    let split = s.zelo.close_round();
    // equal half: 1667/1667/1666 ; vote half: 600:200 of 5000 = 3750/1250/0
    assert_eq!(split, vec![&s.env, 5417, 2917, 1666]);
    assert_eq!(s.zelo.round().number, 2);

    // a new gift follows the new split, the contract keeps nothing
    let (a0, b0, c0) = (s.token.balance(&s.a), s.token.balance(&s.b), s.token.balance(&s.c));
    let d = donor(&s, 100 * USD);
    s.zelo.donate(&d, &d, &(100 * USD), &None);
    assert_eq!(s.token.balance(&s.a) - a0, 54_170_000 * 10);
    assert_eq!(s.token.balance(&s.b) - b0, 29_170_000 * 10);
    assert_eq!(s.token.balance(&s.c) - c0, 16_660_000 * 10);
    assert_eq!(s.token.balance(&s.zelo.address), 0);

    // Zelos carry over: Ana can vote again in round 2
    s.zelo.vote(&ana, &vec![&s.env, 5_000, 5_000, 0]);
}

#[test]
fn no_votes_means_equal_split() {
    let s = setup();
    s.env.ledger().with_mut(|l| l.timestamp += 3600);
    assert_eq!(s.zelo.close_round(), vec![&s.env, 3334, 3333, 3333]);
}

#[test]
fn vote_needs_zelos_and_valid_weights() {
    let s = setup();
    let nobody = Address::generate(&s.env);
    assert_eq!(s.zelo.try_vote(&nobody, &vec![&s.env, 10_000, 0, 0]), Err(Ok(Error::NoZelos)));
    let d = donor(&s, 100 * USD);
    s.zelo.donate(&d, &d, &(10 * USD), &None);
    assert_eq!(s.zelo.try_vote(&d, &vec![&s.env, 5_000, 0, 0]), Err(Ok(Error::BadWeights)));
    assert_eq!(s.zelo.try_vote(&d, &vec![&s.env, 5_000, 5_000]), Err(Ok(Error::BadWeights)));
}

#[test]
fn suspended_institution_gets_nothing_and_no_votes() {
    let s = setup();
    s.zelo.set_active(&s.c, &false);
    let d = donor(&s, 100 * USD);
    s.zelo.donate(&d, &d, &(10 * USD), &None);
    assert_eq!(s.token.balance(&s.c), 0);
    // split renormalized over the two active ones: 5001 / 4999 bps
    assert_eq!(s.token.balance(&s.a), 50_010_000);
    assert_eq!(s.zelo.try_vote(&d, &vec![&s.env, 0, 0, 10_000]), Err(Ok(Error::InstitutionSuspended)));
    assert_eq!(
        s.zelo.try_donate(&d, &d, &(10 * USD), &Some(s.c.clone())),
        Err(Ok(Error::InstitutionSuspended))
    );
}

#[test]
fn direct_gift_and_gift_on_behalf() {
    let s = setup();
    let payer = donor(&s, 100 * USD);
    let person = Address::generate(&s.env);
    s.zelo.donate(&payer, &person, &(20 * USD), &Some(s.b.clone()));
    assert_eq!(s.token.balance(&s.b), 20 * USD);
    assert_eq!(s.zelo.zelos(&person), 200);
    assert_eq!(s.zelo.zelos(&payer), 0);
}

#[test]
fn report_anchored_once() {
    let s = setup();
    let h = BytesN::from_array(&s.env, &[7u8; 32]);
    s.zelo.anchor_report(&s.a, &202701, &h);
    assert_eq!(s.zelo.report(&s.a, &202701), Some(h.clone()));
    assert_eq!(s.zelo.try_anchor_report(&s.a, &202701, &h), Err(Ok(Error::AlreadyAnchored)));
    assert_eq!(s.zelo.try_anchor_report(&s.a, &202713, &h), Err(Ok(Error::BadPeriod)));
}

#[test]
fn preview_matches_donation() {
    let s = setup();
    let p = s.zelo.preview(&(10 * USD));
    let sum: i128 = p.iter().map(|(_, v)| v).sum();
    assert_eq!(sum, 10 * USD);
    assert_eq!(p.len(), 3);
}
