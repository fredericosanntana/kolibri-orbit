//! Inbox: the address a Pix on-ramp (a Stellar anchor) pays into.
//!
//! A Pix lands in one place, but a "community decides" gift has to be split
//! between institutions without anyone holding it. The anchor delivers the
//! dollars here, and `flush` can only do one thing with them: give the whole
//! balance to the Zelo fund, crediting the Zelos to the person who paid the
//! Pix. Anyone can call it. There is no owner, no withdraw and no other
//! destination, so whoever runs the relayer can at worst credit Zelos to the
//! wrong person, never take the money.
#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, symbol_short,
    token, vec, Address, Env, IntoVal, Vec,
};

#[contractclient(name = "ZeloClient")]
pub trait ZeloApi {
    fn donate(env: Env, payer: Address, supporter: Address, amount: i128, to: Option<Address>) -> i128;
    fn preview(env: Env, amount: i128) -> Vec<(Address, i128)>;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Empty = 1,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Zelo,
    Token,
    Flushed,
}

#[contractevent(topics = ["flushed"], data_format = "map")]
pub struct Flushed {
    #[topic]
    pub supporter: Address,
    pub amount: i128,
    pub zelos: i128,
    /// Off-chain reference of the Pix (hash of the anchor's transaction id),
    /// so the institution's books can match it. No personal data.
    pub reference: soroban_sdk::BytesN<32>,
}

#[contract]
pub struct Inbox;

#[contractimpl]
impl Inbox {
    pub fn __constructor(env: Env, zelo: Address, token: Address) {
        env.storage().instance().set(&Key::Zelo, &zelo);
        env.storage().instance().set(&Key::Token, &token);
    }

    /// Gives the whole balance to the Zelo fund on behalf of `supporter`
    /// (split by the vote, or to one institution with `to`). Anyone can call.
    pub fn flush(
        env: Env,
        supporter: Address,
        to: Option<Address>,
        reference: soroban_sdk::BytesN<32>,
    ) -> Result<i128, Error> {
        let zelo_id: Address = env.storage().instance().get(&Key::Zelo).unwrap();
        let token_id: Address = env.storage().instance().get(&Key::Token).unwrap();
        let me = env.current_contract_address();
        let amount = token::Client::new(&env, &token_id).balance(&me);
        if amount <= 0 {
            return Err(Error::Empty);
        }
        let zelo = ZeloClient::new(&env, &zelo_id);

        // Authorize exactly the transfers the fund will make from this inbox.
        let parts: Vec<(Address, i128)> = match &to {
            Some(inst) => vec![&env, (inst.clone(), amount)],
            None => zelo.preview(&amount),
        };
        let mut auths = Vec::new(&env);
        for (inst, part) in parts.iter() {
            auths.push_back(InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: token_id.clone(),
                    fn_name: symbol_short!("transfer"),
                    args: (me.clone(), inst, part).into_val(&env),
                },
                sub_invocations: Vec::new(&env),
            }));
        }
        env.authorize_as_current_contract(auths);

        let zelos = zelo.donate(&me, &supporter, &amount, &to);
        let n: u32 = env.storage().instance().get(&Key::Flushed).unwrap_or(0);
        env.storage().instance().set(&Key::Flushed, &(n + 1));
        Flushed { supporter, amount, zelos, reference }.publish(&env);
        Ok(zelos)
    }

    pub fn zelo(env: Env) -> Address {
        env.storage().instance().get(&Key::Zelo).unwrap()
    }

    pub fn flushed(env: Env) -> u32 {
        env.storage().instance().get(&Key::Flushed).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use soroban_sdk::{
        testutils::Address as _,
        token::{StellarAssetClient, TokenClient},
        Address, BytesN, Env,
    };

    const USD: i128 = 10_000_000;

    #[test]
    fn flush_splits_by_vote_and_credits_the_pix_payer() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let zelo_id = env.register(zelo::Zelo, (admin.clone(), token_id.clone(), 5 * USD, 10i128, 3600u64));
        let z = zelo::ZeloClient::new(&env, &zelo_id);
        let (a, b) = (Address::generate(&env), Address::generate(&env));
        env.mock_all_auths();
        z.add_institution(&a);
        z.add_institution(&b);
        env.set_auths(&[]);

        let inbox_id = env.register(Inbox, (zelo_id.clone(), token_id.clone()));
        let inbox = InboxClient::new(&env, &inbox_id);
        // the anchor pays the inbox (minting stands in for the anchor here)
        env.mock_all_auths();
        StellarAssetClient::new(&env, &token_id).mint(&inbox_id, &(20 * USD));
        env.set_auths(&[]);

        // No mocked auth from here on: the inbox authorizes its own transfers.
        let person = Address::generate(&env);
        let r = BytesN::from_array(&env, &[1u8; 32]);
        let zelos = inbox.flush(&person, &None, &r);
        let tk = TokenClient::new(&env, &token_id);
        assert_eq!(zelos, 200);
        assert_eq!(tk.balance(&a), 10 * USD);
        assert_eq!(tk.balance(&b), 10 * USD);
        assert_eq!(tk.balance(&inbox_id), 0);
        assert_eq!(z.zelos(&person), 200);
        assert_eq!(inbox.try_flush(&person, &None, &r), Err(Ok(Error::Empty)));

        // direct gift through the inbox
        env.mock_all_auths();
        StellarAssetClient::new(&env, &token_id).mint(&inbox_id, &(6 * USD));
        env.set_auths(&[]);
        inbox.flush(&person, &Some(b.clone()), &r);
        assert_eq!(tk.balance(&b), 16 * USD);
        assert_eq!(z.zelos(&person), 260);
    }
}
