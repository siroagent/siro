// New-wallet rewards: the first 15 outside wallets, one per person, each get 1,000,000 $SIRO once they claim.
// A claim is a signed message, nothing more: it moves no token and approves nothing. The team sends $SIRO by
// hand to each wallet that claimed and records the transaction. Whatever is not claimed when claims close is
// burned. Checked on 17 Dec 2026, see docs/siro-10 in the private notes for how each wallet was checked.

export const REWARD_SIRO = 1_000_000;
export const CLAIMS_CLOSE = "2026-12-25T23:59:59Z";

/** Lower case, in the order each wallet first paid. */
export const REWARD_WALLETS = [
  "0xb240fbfadedd77ab8300bee42e4942cd18efb6ca",
  "0x63df58905a9e6cc7598a31e24bfa97322034e022",
  "0x46232dbb2b70f5b30722dd13d404f054bdf86171",
  "0xd56e6357da7ac4110a4491fa1adaffc4d3b88e90",
  "0x9b59abf3dc92e7f60a6eeb7c1dedc6deb0bb4e51",
  "0xeda6e1203f26d0e68a0d57c10317ae03a093d776",
  "0x5f11a48230f7cdab91a2361576239091e4b1165b",
  "0x3d973d56074fa8efeae25a00610e2f456a67a060",
  "0x4fe3b13f09b91fa04862d41bf4170ebdb7db0447",
  "0xb614a98a5e22a17df765da74f97fd25daf6c1410",
  "0x9aedce8d4cf0bdfe68158f50f5ef85af53a29bee",
  "0xfe77eec4bd9f13fd17800520a84411e1e4db2251",
  "0x164772b0bc22afabe856a41bf2c78cf23da936c3",
  "0x331ace974eff9d64dc8a4068e54ef977ad4743da",
  "0xeb12a66fa960261619dcbd5afb8ab99eb0439614",
] as const;

export const isRewardWallet = (a: string) => (REWARD_WALLETS as readonly string[]).includes(a.toLowerCase());

/** The exact text a winner signs. The address is lower case so every wallet shows the same text. */
export const claimMessage = (address: string) =>
  `Siro new-wallet reward\n\nI claim 1,000,000 $SIRO for ${address.toLowerCase()}, sent to this same address on Robinhood Chain.\n\nThis signature sends nothing and approves nothing.`;

export type RewardRow = { address: string; claimedAt: string | null; tx: string | null };
export type Rewards = { amount: number; closesAt: string; open: boolean; wallets: RewardRow[]; burnTx: string | null };
