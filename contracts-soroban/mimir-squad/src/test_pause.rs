#![cfg(test)]

use soroban_sdk::testutils::{Address as _, Events, MockAuth, MockAuthInvoke};
use soroban_sdk::{Address, Event, IntoVal};

use crate::events::PauseChanged;
use crate::test_common::{Fixture, DEFAULT_DURATION, USDC};
use crate::types::{Error, SIDE_A, SIDE_B};

#[test]
fn set_paused_emits_pause_changed_event() {
    let f = Fixture::new();
    assert!(!f.client().is_paused());

    f.client().set_paused(&true);
    let emitted = f.env.events().all();
    let expected_paused = PauseChanged { paused: true }.to_xdr(&f.env, &f.contract_id);
    assert!(emitted.events().iter().any(|e| e == &expected_paused));
    assert!(f.client().is_paused());

    f.client().set_paused(&false);
    let emitted = f.env.events().all();
    let expected_unpaused = PauseChanged { paused: false }.to_xdr(&f.env, &f.contract_id);
    assert!(emitted.events().iter().any(|e| e == &expected_unpaused));
    assert!(!f.client().is_paused());
}

#[test]
fn set_paused_noop_does_not_emit_duplicate_event() {
    let f = Fixture::new();

    // Already unpaused: calling set_paused(false) should not emit PauseChanged.
    f.client().set_paused(&false);
    let expected_false = PauseChanged { paused: false }.to_xdr(&f.env, &f.contract_id);
    assert!(!f
        .env
        .events()
        .all()
        .events()
        .iter()
        .any(|e| e == &expected_false));

    // Pause once, then call set_paused(true) again: second call emits nothing.
    f.client().set_paused(&true);
    f.client().set_paused(&true);
    let expected_true = PauseChanged { paused: true }.to_xdr(&f.env, &f.contract_id);
    assert!(!f
        .env
        .events()
        .all()
        .events()
        .iter()
        .any(|e| e == &expected_true));
}

#[test]
#[should_panic]
fn unauthorized_caller_cannot_set_paused() {
    let f = Fixture::new();
    let attacker = Address::generate(&f.env);

    f.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &f.contract_id,
            fn_name: "set_paused",
            args: (true,).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);

    f.client().set_paused(&true);
}

#[test]
fn pause_blocks_create_and_deposit_but_allows_withdrawals_and_claims() {
    let f = Fixture::new();
    let captain = f.user(0);
    let alice = f.user(100 * USDC);
    let bob = f.user(100 * USDC);

    // Market 1: will test pre-deadline withdrawal while paused.
    let m1 = f.market(&captain, 0);
    f.client().deposit(&alice, &m1, &SIDE_A, &(40 * USDC));

    // Market 2: will be resolved and claimed while paused.
    let m2 = f.market(&captain, 0);
    f.client().deposit(&alice, &m2, &SIDE_A, &(50 * USDC));
    f.client().deposit(&bob, &m2, &SIDE_B, &(50 * USDC));

    // Pause the squad contract.
    f.client().set_paused(&true);

    // New market creation and new deposits are blocked with Error::Paused.
    let deadline = f.now() + DEFAULT_DURATION;
    assert_eq!(
        f.client()
            .try_create_market(&captain, &f.str("Paused?"), &deadline, &0),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        f.client().try_deposit(&bob, &m1, &SIDE_B, &(10 * USDC)),
        Err(Ok(Error::Paused))
    );

    // Pre-deadline withdrawal remains unaffected by the pause.
    let alice_before_withdraw = f.token().balance(&alice);
    f.client()
        .withdraw_before_deadline(&alice, &m1, &SIDE_A, &(40 * USDC));
    assert_eq!(f.token().balance(&alice), alice_before_withdraw + 40 * USDC);

    // Advance past deadline, resolve m2, and confirm claim remains unaffected.
    f.advance_by(DEFAULT_DURATION);
    f.client().resolve(&m2, &SIDE_A);

    let alice_before_claim = f.token().balance(&alice);
    let net = f.client().claim(&alice, &m2, &SIDE_A);
    assert_eq!(net, 100 * USDC);
    assert_eq!(f.token().balance(&alice), alice_before_claim + 100 * USDC);

    // Unpausing restores market creation and deposits.
    f.client().set_paused(&false);
    let m3 = f.market(&captain, 0);
    f.client().deposit(&bob, &m3, &SIDE_B, &(10 * USDC));
    assert_eq!(f.client().get_deposit(&m3, &SIDE_B, &bob), 10 * USDC);
}
