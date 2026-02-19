use anchor_instruction_sysvar::Ed25519InstructionSignatures;
use anchor_lang::{
    prelude::*,
    system_program::{transfer, Transfer},
};
use solana_program::{
    hash::hash,
    sysvar::instructions::load_instruction_at_checked,
};

use crate::{errors::DiceError, state::Bet};

#[derive(Accounts)]
pub struct ResolveBet<'info> {
    #[account(mut)]
    pub house: Signer<'info>,
    #[account(mut)]
    pub player: SystemAccount<'info>,
    #[account(
        mut,
        seeds = [b"vault", house.key().as_ref()],
        bump
    )]
    pub vault: SystemAccount<'info>,
    #[account(
        mut,
        close = player,
        seeds = [b"bet", vault.key().as_ref(), bet.seed.to_le_bytes().as_ref()],
        bump = bet.bump
    )]
    pub bet: Account<'info, Bet>,
    /// CHECK: This is safe
    #[account(address = solana_program::sysvar::instructions::id())]
    pub instruction_sysvar: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

impl<'info> ResolveBet<'info> {
    pub fn verify_ed25519_signature(&self, sig: &[u8]) -> Result<()> {
        let ed25519_ix =
            load_instruction_at_checked(0, &self.instruction_sysvar)
                .map_err(|_| DiceError::Ed25519Header)?;

        require_keys_eq!(
            ed25519_ix.program_id,
            solana_program::ed25519_program::id(),
            DiceError::Ed25519Program
        );

        let signatures =
            Ed25519InstructionSignatures::unpack(&ed25519_ix.data)
                .map_err(|_| DiceError::Ed25519Header)?;

        let signature = signatures
            .0
            .first()
            .ok_or(DiceError::Ed25519Signature)?;

        let signer = signature
            .public_key
            .ok_or(DiceError::Ed25519Pubkey)?;

        require_keys_eq!(signer, self.house.key(), DiceError::Ed25519Pubkey);

        let sig_bytes = signature
            .signature
            .ok_or(DiceError::Ed25519Signature)?;

        require!(sig_bytes.as_ref() == sig, DiceError::Ed25519Signature);

        let msg = signature
            .message
            .as_ref()
            .ok_or(DiceError::Ed25519Message)?;

        require!(*msg == self.bet.to_slice(), DiceError::Ed25519Message);

        Ok(())
    }

    pub fn resolve_bet(&mut self, sig: &[u8], bumps: &ResolveBetBumps) -> Result<()> {
        let hash_bytes = hash(sig).to_bytes();

        let result = hash_bytes
            .chunks_exact(16)
            .fold(0u128, |acc, chunk| {
                acc.wrapping_add(u128::from_le_bytes(chunk.try_into().unwrap()))
            });

        let roll_result = (result % 100) + 1;

        if roll_result > self.bet.roll as u128 {
            let payout = (self.bet.amount as u128)
                .checked_mul(10_000)
                .and_then(|v| v.checked_div(self.bet.roll as u128))
                .and_then(|v| v.checked_div(100))
                .ok_or(DiceError::Overflow)? as u64;

            let signer_seeds: &[&[&[u8]]] = &[&[
                b"vault",
                self.house.to_account_info().key.as_ref(),
                &[bumps.vault],
            ]];

            let ctx = CpiContext::new_with_signer(
                self.system_program.to_account_info(),
                Transfer {
                    from: self.vault.to_account_info(),
                    to: self.player.to_account_info(),
                },
                signer_seeds,
            );

            transfer(ctx, payout)?;
        }

        Ok(())
    }
}
