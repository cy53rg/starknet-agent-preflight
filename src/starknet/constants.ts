import { feltEquals, starknetSelectorFromName } from "./felt.js";

export type StarknetNetwork = "mainnet" | "sepolia";

export interface StarknetTokenInfo {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  network: StarknetNetwork;
  isFeeToken: boolean;
}

export const STARKNET_CHAIN_IDS: Record<StarknetNetwork, { hex: string; name: string }> = {
  mainnet: {
    hex: "0x534e5f4d41494e",
    name: "SN_MAIN"
  },
  sepolia: {
    hex: "0x534e5f5345504f4c4941",
    name: "SN_SEPOLIA"
  }
};

// Public JSON-RPC endpoints ordered with live-verified endpoints first,
// followed by standard community/provider fallbacks.
export const STARKNET_PUBLIC_RPCS: Record<StarknetNetwork, readonly string[]> = {
  mainnet: [
    "https://starknet-rpc.publicnode.com",
    "https://starknet-mainnet.public.blastapi.io/rpc/v0_7",
    "https://free-rpc.nethermind.io/mainnet-juno/v0_7",
    "https://rpc.starknet.lava.build:443"
  ],
  sepolia: [
    "https://starknet-sepolia-rpc.publicnode.com",
    "https://starknet-sepolia.drpc.org",
    "https://starknet-sepolia.public.blastapi.io/rpc/v0_7",
    "https://free-rpc.nethermind.io/sepolia-juno/v0_7"
  ]
};

// Official Starknet token addresses.
export const STARKNET_TOKENS: Record<StarknetNetwork, readonly StarknetTokenInfo[]> = {
  mainnet: [
    {
      symbol: "STRK",
      name: "Starknet Token",
      address: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
      decimals: 18,
      network: "mainnet",
      isFeeToken: true
    },
    {
      symbol: "ETH",
      name: "Ether",
      address: "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7",
      decimals: 18,
      network: "mainnet",
      isFeeToken: true
    },
    {
      symbol: "USDC",
      name: "USD Coin",
      address: "0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8",
      decimals: 6,
      network: "mainnet",
      isFeeToken: false
    }
  ],
  sepolia: [
    {
      symbol: "STRK",
      name: "Starknet Token",
      address: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
      decimals: 18,
      network: "sepolia",
      isFeeToken: true
    },
    {
      symbol: "ETH",
      name: "Ether",
      address: "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7",
      decimals: 18,
      network: "sepolia",
      isFeeToken: true
    },
    {
      symbol: "USDC",
      name: "USD Coin (Sepolia)",
      address: "0x053b40a647cedfca6ca84f542a0fe36736031905a9639a7f19a3c1e66bfd5080",
      decimals: 6,
      network: "sepolia",
      isFeeToken: false
    }
  ]
};

export const STARKNET_SELECTORS = {
  balanceOf: starknetSelectorFromName("balanceOf"),
  balance_of: starknetSelectorFromName("balance_of"),
  transfer: starknetSelectorFromName("transfer"),
  transferFrom: starknetSelectorFromName("transferFrom"),
  transfer_from: starknetSelectorFromName("transfer_from"),
  approve: starknetSelectorFromName("approve"),
  decimals: starknetSelectorFromName("decimals"),
  symbol: starknetSelectorFromName("symbol"),
  name: starknetSelectorFromName("name"),
  Transfer: starknetSelectorFromName("Transfer"),
  upgrade: starknetSelectorFromName("upgrade"),
  replace_class: starknetSelectorFromName("replace_class"),
  replace_class_hash: starknetSelectorFromName("replace_class_hash"),
  set_implementation: starknetSelectorFromName("set_implementation"),
  __validate__: starknetSelectorFromName("__validate__"),
  __execute__: starknetSelectorFromName("__execute__"),
  __validate_declare__: starknetSelectorFromName("__validate_declare__"),
  __validate_deploy__: starknetSelectorFromName("__validate_deploy__"),
  is_valid_signature: starknetSelectorFromName("is_valid_signature"),
  isValidSignature: starknetSelectorFromName("isValidSignature"),
  execute_from_outside: starknetSelectorFromName("execute_from_outside"),
  execute_from_outside_v2: starknetSelectorFromName("execute_from_outside_v2"),
  is_valid_outside_execution_nonce: starknetSelectorFromName("is_valid_outside_execution_nonce")
} as const;

export function getStarknetTokens(network: StarknetNetwork): readonly StarknetTokenInfo[] {
  return STARKNET_TOKENS[network];
}

export function findStarknetToken(
  network: StarknetNetwork,
  symbolOrAddress: string
): StarknetTokenInfo | undefined {
  const trimmed = symbolOrAddress.trim();
  const upper = trimmed.toUpperCase();
  return STARKNET_TOKENS[network].find(
    (t) => t.symbol.toUpperCase() === upper || feltEquals(t.address, trimmed)
  );
}
