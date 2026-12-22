#![cfg(test)]

use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{Address, IntoVal};

use crate::test_common::Fixture;
use crate::types::{Error, ORACLE_TIMELOCK_SECONDS};

const TIMELOCK: u64 = ORACLE_TIMELOCK_SECONDS;

#[test]
fn test_queue_oracle_by_current_oracle() {
    let f = Fixture::new();
    let new_oracle = Address::generate(&f.env);

    f.client().queue_oracle(&new_oracle);

    let pending = f.client().get_pending_oracle().unwrap();
    assert_eq!(pending.next, new_oracle);
    assert_eq!(pending.executable_at, f.now() + TIMELOCK);
    assert_eq!(f.client().get_oracle(), f.oracle);
}

#[test]
fn test_cancel_oracle_by_current_oracle() {
    let f = Fixture::new();
    let new_oracle = Address::generate(&f.env);

    f.client().queue_oracle(&new_oracle);
    f.client().cancel_oracle();

    assert!(f.client().get_pending_oracle().is_none());
    assert_eq!(f.client().get_oracle(), f.oracle);
}

#[test]
fn test_execute_early_returns_timelocked() {
    let f = Fixture::new();
    let new_oracle = Address::generate(&f.env);

    f.client().queue_oracle(&new_oracle);
    let pending = f.client().get_pending_oracle().unwrap();

    // Immediately after queueing, execution must fail with Timelocked.
    assert_eq!(f.client().try_execute_oracle(), Err(Ok(Error::Timelocked)));
    assert_eq!(f.client().get_oracle(), f.oracle);

    // One second before the timelock expires, execution must still fail.
    f.advance_to(pending.executable_at - 1);
    assert_eq!(f.client().try_execute_oracle(), Err(Ok(Error::Timelocked)));
    assert_eq!(f.client().get_oracle(), f.oracle);
    assert_eq!(f.client().get_pending_oracle(), Some(pending));
}

#[test]
fn test_execute_after_timelock() {
    let f = Fixture::new();
    let new_oracle = Address::generate(&f.env);

    f.client().queue_oracle(&new_oracle);
    f.advance_by(TIMELOCK);
    f.client().execute_oracle();

    assert_eq!(f.client().get_oracle(), new_oracle);
    assert!(f.client().get_pending_oracle().is_none());
}

#[test]
#[should_panic]
fn test_unauthorized_queue_panics() {
    let f = Fixture::new();
    let new_oracle = Address::generate(&f.env);
    let attacker = Address::generate(&f.env);

    f.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &f.contract_id,
            fn_name: "queue_oracle",
            args: (&new_oracle,).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);

    f.client().queue_oracle(&new_oracle);
}
