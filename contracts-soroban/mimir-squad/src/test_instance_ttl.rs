#![cfg(test)]

extern crate std;

use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::testutils::storage::Instance as _;
use soroban_sdk::Address;

use crate::storage::{BUMP_EXTEND, BUMP_THRESHOLD};
use crate::test_common::{Fixture, DEFAULT_DURATION, USDC};
use crate::types::{SIDE_A, SIDE_B};

fn instance_ttl(f: &Fixture) -> u32 {
    f.env.as_contract(&f.contract_id, || f.env.storage().instance().get_ttl())
}

#[test]
fn initialize_extends_instance_ttl() {
    let f = Fixture::new();
    let ttl = instance_ttl(&f);
    assert!(ttl >= BUMP_THRESHOLD);
    assert!(ttl <= BUMP_EXTEND);
}

#[test]
fn state_changing_entry_points_extend_instance_ttl_but_views_do_not() {
    let f = Fixture::new();
    let captain = f.user(0);
    let a1 = f.user(100 * USDC);
    let b1 = f.user(100 * USDC);

    // Advance ledger close to expiry so a bump is observable.
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });

    let before_view = instance_ttl(&f);
    assert!(before_view <= 100, "test setup should be near expiry");

    // Read-only views must not extend instance TTL.
    let _ = f.client().get_market_count();
    let _ = f.client().get_usdc();
    let _ = f.client().get_oracle();
    let after_view = instance_ttl(&f);
    assert_eq!(after_view, before_view);

    // State-changing entry points must extend instance TTL.
    let market_id = f.market(&captain, 0);
    let after_create = instance_ttl(&f);
    assert_eq!(after_create, BUMP_EXTEND);

    // Drive close to expiry again and verify another write bumps.
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    let before_deposit = instance_ttl(&f);
    assert!(before_deposit <= 100);

    // view still no bump
    let _ = f.client().get_market(&market_id);
    assert_eq!(instance_ttl(&f), before_deposit);

    f.client().deposit(&a1, &market_id, &SIDE_A, &(10 * USDC));
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().deposit(&b1, &market_id, &SIDE_B, &(10 * USDC));
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    // Withdraw before deadline (state-changing).
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    let before_withdraw = instance_ttl(&f);
    f.client().withdraw_before_deadline(&a1, &market_id, &SIDE_A, &(1 * USDC));
    assert!(instance_ttl(&f) > before_withdraw);
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    // Resolve path: advance past deadline, then resolve.
    f.advance_by(DEFAULT_DURATION);
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    let before_resolve = instance_ttl(&f);
    let _ = f.client().get_settlement_readiness(&market_id); // view
    assert_eq!(instance_ttl(&f), before_resolve);
    f.client().resolve(&market_id, &SIDE_A);
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    // Claim (state-changing).
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    let before_claim = instance_ttl(&f);
    let _ = f.client().preview_claim(&market_id, &SIDE_A, &a1); // view
    assert_eq!(instance_ttl(&f), before_claim);
    f.client().claim(&a1, &market_id, &SIDE_A);
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);
}

#[test]
fn timelock_entry_points_extend_instance_ttl() {
    let f = Fixture::new();
    let new_oracle = Address::generate(&f.env);
    let new_recipient = Address::generate(&f.env);

    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    let before = instance_ttl(&f);
    let _ = f.client().get_pending_oracle(); // view
    assert_eq!(instance_ttl(&f), before);

    f.client().queue_oracle(&new_oracle);
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().cancel_oracle();
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().queue_oracle(&new_oracle);
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    f.advance_by(crate::types::ORACLE_TIMELOCK_SECONDS);
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().execute_oracle();
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    // Fee recipient timelock path.
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().queue_fee_recipient(&new_recipient);
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().cancel_fee_recipient();
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().queue_fee_recipient(&new_recipient);
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);

    f.advance_by(crate::types::FEE_RECIPIENT_TIMELOCK_SECONDS);
    f.env.ledger().with_mut(|li| {
        li.sequence_number += BUMP_EXTEND - 50;
    });
    f.client().execute_fee_recipient();
    assert_eq!(instance_ttl(&f), BUMP_EXTEND);
}
