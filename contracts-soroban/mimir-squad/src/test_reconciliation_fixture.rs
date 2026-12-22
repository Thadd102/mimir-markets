#![cfg(test)]

extern crate std;

use soroban_sdk::testutils::Address as _;
use soroban_sdk::Address;

use crate::test_common::{Fixture, DEFAULT_DURATION, USDC};
use crate::types::{Error, BPS_DIVISOR, SIDE_A, SIDE_B};

const FEE_BPS: u32 = 200;
const ALICE_DEPOSIT_A: i128 = 100 * USDC;
const BOB_DEPOSIT_A: i128 = 50 * USDC;
const CAROL_DEPOSIT_B: i128 = 60 * USDC;
const DAVE_DEPOSIT_B: i128 = 40 * USDC;
const ALICE_WITHDRAW: i128 = 20 * USDC;

#[test]
fn reconciliation_fixture_conserves_escrow_across_lifecycle() {
    let f = Fixture::new();
    let captain = f.user(0);
    let alice = f.user(200 * USDC);
    let bob = f.user(200 * USDC);
    let carol = f.user(200 * USDC);
    let dave = f.user(200 * USDC);
    let id = f.market(&captain, FEE_BPS);

    f.client()
        .deposit(&alice, &id, &SIDE_A, &ALICE_DEPOSIT_A);
    f.client().deposit(&bob, &id, &SIDE_A, &BOB_DEPOSIT_A);
    f.client()
        .deposit(&carol, &id, &SIDE_B, &CAROL_DEPOSIT_B);
    f.client().deposit(&dave, &id, &SIDE_B, &DAVE_DEPOSIT_B);

    let deposited_total =
        ALICE_DEPOSIT_A + BOB_DEPOSIT_A + CAROL_DEPOSIT_B + DAVE_DEPOSIT_B;
    let after_deposits = f.client().get_market(&id);
    assert_eq!(f.escrow_balance(), deposited_total);
    assert_eq!(
        after_deposits.pool_a,
        ALICE_DEPOSIT_A + BOB_DEPOSIT_A
    );
    assert_eq!(
        after_deposits.pool_b,
        CAROL_DEPOSIT_B + DAVE_DEPOSIT_B
    );

    f.client()
        .withdraw_before_deadline(&alice, &id, &SIDE_A, &ALICE_WITHDRAW);

    let pot = deposited_total - ALICE_WITHDRAW;
    let alice_principal = ALICE_DEPOSIT_A - ALICE_WITHDRAW;
    let winner_pool = alice_principal + BOB_DEPOSIT_A;
    let after_withdraw = f.client().get_market(&id);
    assert_eq!(after_withdraw.pool_a, winner_pool);
    assert_eq!(
        after_withdraw.pool_b,
        CAROL_DEPOSIT_B + DAVE_DEPOSIT_B
    );
    assert_eq!(f.escrow_balance(), pot);
    assert_eq!(
        f.token().balance(&alice),
        200 * USDC - ALICE_DEPOSIT_A + ALICE_WITHDRAW
    );

    f.advance_by(DEFAULT_DURATION);
    f.client().resolve(&id, &SIDE_A);

    let resolved = f.client().get_market(&id);
    assert!(resolved.resolved);
    assert_eq!(resolved.result, SIDE_A);
    assert_eq!(resolved.remaining_escrow, pot);
    assert_eq!(f.escrow_balance(), pot);

    let alice_preview = f.client().preview_claim(&id, &SIDE_A, &alice);
    let bob_losing_preview = f.client().preview_claim(&id, &SIDE_B, &bob);
    assert_eq!(bob_losing_preview.net, 0);

    let expected_alice_gross = pot * alice_principal / winner_pool;
    let expected_alice_fee = (expected_alice_gross - alice_principal) * FEE_BPS as i128
        / BPS_DIVISOR;
    let expected_alice_net = expected_alice_gross - expected_alice_fee;

    let alice_net = f.client().claim(&alice, &id, &SIDE_A);
    assert_eq!(alice_net, alice_preview.net);
    assert_eq!(alice_net, expected_alice_net);
    assert_eq!(alice_net, 1_403_076_923);

    let after_alice = f.client().get_market(&id);
    let fees_after_alice = f.client().get_accrued_fees();
    assert_eq!(fees_after_alice, expected_alice_fee);
    assert_eq!(fees_after_alice, 12_307_692);
    assert_eq!(
        after_alice.remaining_escrow,
        pot - expected_alice_gross
    );
    assert_eq!(
        f.escrow_balance(),
        after_alice.remaining_escrow + fees_after_alice
    );

    let expected_bob_gross = pot - expected_alice_gross;
    let expected_bob_fee =
        (expected_bob_gross - BOB_DEPOSIT_A) * FEE_BPS as i128 / BPS_DIVISOR;
    let expected_bob_net = expected_bob_gross - expected_bob_fee;

    let bob_net = f.client().claim(&bob, &id, &SIDE_A);
    assert_eq!(bob_net, expected_bob_net);
    assert_eq!(bob_net, 876_923_078);

    let after_bob = f.client().get_market(&id);
    let total_fees = f.client().get_accrued_fees();
    assert_eq!(total_fees, expected_alice_fee + expected_bob_fee);
    assert_eq!(total_fees, 19_999_999);
    assert_eq!(after_bob.remaining_escrow, 0);
    assert_eq!(after_bob.winner_claims, 2);

    assert_eq!(alice_net + bob_net + total_fees, pot);
    assert_eq!(f.escrow_balance(), total_fees);

    let carol_err = f
        .client()
        .try_claim(&carol, &id, &SIDE_B)
        .unwrap_err()
        .unwrap();
    let dave_err = f
        .client()
        .try_claim(&dave, &id, &SIDE_B)
        .unwrap_err()
        .unwrap();
    assert_eq!(carol_err, Error::NotWinner);
    assert_eq!(dave_err, Error::NotWinner);

    assert_eq!(
        f.token().balance(&carol),
        200 * USDC - CAROL_DEPOSIT_B
    );
    assert_eq!(f.token().balance(&dave), 200 * USDC - DAVE_DEPOSIT_B);
    assert_eq!(f.escrow_balance(), total_fees);
}

#[test]
fn reconciliation_fixture_rejects_double_claim_after_settlement() {
    let f = Fixture::new();
    let captain = f.user(0);
    let alice = f.user(200 * USDC);
    let bob = f.user(200 * USDC);
    let carol = f.user(200 * USDC);
    let dave = f.user(200 * USDC);
    let id = f.market(&captain, FEE_BPS);

    f.client()
        .deposit(&alice, &id, &SIDE_A, &ALICE_DEPOSIT_A);
    f.client().deposit(&bob, &id, &SIDE_A, &BOB_DEPOSIT_A);
    f.client()
        .deposit(&carol, &id, &SIDE_B, &CAROL_DEPOSIT_B);
    f.client().deposit(&dave, &id, &SIDE_B, &DAVE_DEPOSIT_B);
    f.client()
        .withdraw_before_deadline(&alice, &id, &SIDE_A, &ALICE_WITHDRAW);
    f.advance_by(DEFAULT_DURATION);
    f.client().resolve(&id, &SIDE_A);

    let first = f.client().claim(&alice, &id, &SIDE_A);
    let second = f.client().claim(&alice, &id, &SIDE_A);
    assert!(first > 0);
    assert_eq!(second, 0);
    assert_eq!(f.client().get_market(&id).winner_claims, 1);
    assert_eq!(
        f.escrow_balance(),
        f.client().get_market(&id).remaining_escrow + f.client().get_accrued_fees()
    );
}
