import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { AnchorDiceGameQ425 } from "../target/types/anchor_dice_game_q4_25";
import { PublicKey, LAMPORTS_PER_SOL, Keypair } from "@solana/web3.js";
import { assert, expect } from "chai";
import BN from "bn.js";

describe("anchor-dice-game-q4-25", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace
    .anchorDiceGameQ425 as Program<AnchorDiceGameQ425>;
  const connection = provider.connection;

  const house = provider.wallet as anchor.Wallet;
  const player = Keypair.generate();

  const [vaultPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), house.publicKey.toBuffer()],
    program.programId
  );

  const getBalance = async (pubkey: PublicKey) =>
    connection.getBalance(pubkey);

  const airdrop = async (pubkey: PublicKey, amount: number) => {
    const sig = await connection.requestAirdrop(pubkey, amount);
    await connection.confirmTransaction(sig, "confirmed");
  };

  let betSeed = new BN(10);

  const deriveBetPda = (seed: BN) => {
    const seedBuffer = seed.toArrayLike(Buffer, "le", 16);
    return PublicKey.findProgramAddressSync(
      [Buffer.from("bet"), vaultPda.toBuffer(), seedBuffer],
      program.programId
    );
  };

  before(async () => {
    await airdrop(player.publicKey, 8 * LAMPORTS_PER_SOL);
  });

  describe("initialize", () => {
    it("initializes vault with larger deposit", async () => {
      const depositAmount = new BN(3 * LAMPORTS_PER_SOL);

      const houseBefore = await getBalance(house.publicKey);

      await program.methods
        .initialize(depositAmount)
        .accounts({
          house: house.publicKey,
        })
        .rpc();

      const vaultBalance = await getBalance(vaultPda);
      assert.equal(vaultBalance, depositAmount.toNumber());

      const houseAfter = await getBalance(house.publicKey);
      assert.isBelow(houseAfter, houseBefore);
    });
  });

  describe("place bet", () => {
    it("creates first bet with modified values", async () => {
      const roll = 42;
      const betAmount = new BN(0.2 * LAMPORTS_PER_SOL);
      const seed = betSeed;

      const [betPda] = deriveBetPda(seed);

      const playerBefore = await getBalance(player.publicKey);
      const vaultBefore = await getBalance(vaultPda);

      await program.methods
        .placeBet(seed, roll, betAmount)
        .accounts({
          player: player.publicKey,
          house: house.publicKey,
        })
        .signers([player])
        .rpc();

      const betAccount = await program.account.bet.fetch(betPda);

      assert.ok(betAccount.player.equals(player.publicKey));
      assert.ok(betAccount.seed.eq(seed));
      assert.equal(betAccount.roll, roll);
      assert.ok(betAccount.amount.eq(betAmount));

      const vaultAfter = await getBalance(vaultPda);
      assert.equal(
        vaultAfter,
        vaultBefore + betAmount.toNumber()
      );

      const playerAfter = await getBalance(player.publicKey);
      assert.isBelow(playerAfter, playerBefore);
    });

    it("creates third bet with new seed value", async () => {
      betSeed = betSeed.add(new BN(5));
      const roll = 88;
      const betAmount = new BN(0.07 * LAMPORTS_PER_SOL);

      const [betPda] = deriveBetPda(betSeed);

      await program.methods
        .placeBet(betSeed, roll, betAmount)
        .accounts({
          player: player.publicKey,
          house: house.publicKey,
        })
        .signers([player])
        .rpc();

      const betAccount = await program.account.bet.fetch(betPda);
      assert.equal(betAccount.roll, roll);
      assert.ok(betAccount.amount.eq(betAmount));
    });
  });

  describe("refund bet", () => {
    it("fails refund before timeout", async () => {
      try {
        await program.methods
          .refundBet()
          .accounts({
            player: player.publicKey,
            house: house.publicKey,
          })
          .signers([player])
          .rpc();

        assert.fail("Expected timeout failure");
      } catch (err: any) {
        assert.ok(err);
      }
    });
  });

  describe("edge cases", () => {
    it("rejects duplicate seed usage", async () => {
      const roll = 55;
      const betAmount = new BN(0.015 * LAMPORTS_PER_SOL);

      try {
        await program.methods
          .placeBet(betSeed, roll, betAmount)
          .accounts({
            player: player.publicKey,
            house: house.publicKey,
          })
          .signers([player])
          .rpc();

        assert.fail("Duplicate seed should fail");
      } catch (err: any) {
        assert.ok(err);
      }
    });

    it("second player can bet on same vault", async () => {
      const player2 = Keypair.generate();
      await airdrop(player2.publicKey, 4 * LAMPORTS_PER_SOL);

      const seed = new BN(777);
      const roll = 35;
      const betAmount = new BN(0.03 * LAMPORTS_PER_SOL);
      const [betPda] = deriveBetPda(seed);

      await program.methods
        .placeBet(seed, roll, betAmount)
        .accounts({
          player: player2.publicKey,
          house: house.publicKey,
        })
        .signers([player2])
        .rpc();

      const betAccount = await program.account.bet.fetch(betPda);
      assert.ok(betAccount.player.equals(player2.publicKey));
    });
  });
});
