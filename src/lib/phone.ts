// Phone browsers have no wallet extensions, and a wallet app is only reachable from its own built-in browser.

/** iPadOS reports itself as a Mac, so a Mac with a touch screen counts too. */
export const isPhone = (ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints) => /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

/** Links that open a page in a wallet's own browser. Without the app they lead to its download page.
 *  Trust Wallet is left out: on 30 Dec 2026 its documented link dropped the address and opened Trust's homepage. */
export const walletAppLinks = (href: string): { name: string; href: string }[] => {
  const u = new URL(href);
  const page = encodeURIComponent(u.origin + u.pathname + u.search);
  return [
    // https://docs.metamask.io/metamask-connect/evm/guides/metamask-exclusive/use-deeplinks/
    { name: "MetaMask", href: `https://link.metamask.io/dapp/${u.host}${u.pathname}${u.search}` },
    // https://docs.phantom.com/phantom-deeplinks/other-methods/browse
    { name: "Phantom", href: `https://phantom.com/ul/browse/${page}?ref=${encodeURIComponent(u.origin)}` },
    // RabbyHub/rabby-mobile, apps/mobile/src/constant/universalLink.ts
    { name: "Rabby", href: `https://go.rabby.io/mobile/?_cmd=open-dapp&dapp=${page}` },
    { name: "Coinbase Wallet", href: `https://go.cb-w.com/dapp?cb_url=${page}` },
    // OKX's page passes the inner okx:// link to the app, so the address is encoded twice.
    { name: "OKX Wallet", href: `https://web3.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${page}`)}` },
    // https://web3.bitget.com/en/docs/configuration/deeplink/
    { name: "Bitget Wallet", href: `https://bkcode.vip/?action=dapp&url=${page}` },
    // https://imtoken.gitbook.io/developers/products/universal-links
    { name: "imToken", href: `https://connect.token.im/link/navigate/DappView?url=${page}` },
  ];
};

/** Phone wallets that take a WalletConnect code, with the app links from WalletConnect's own registry
 *  (explorer-api.walletconnect.com, read 30 Dec 2026). The last entry lets the phone choose. */
const CODE_APPS: [string, string][] = [
  ["Trust Wallet", "trust://"],
  ["Robinhood Wallet", "robinhood-wallet://"],
  ["Uniswap Wallet", "uniswap://"],
  ["Rainbow", "rainbow://"],
  ["Zerion", "zerion://"],
  ["SafePal", "safepalwallet://"],
  ["Binance Wallet", "bnc://app.binance.com/cedefi/"],
];
export const codeLinks = (uri: string) => [...CODE_APPS.map(([name, app]) => ({ name, app, href: `${app}wc?uri=${encodeURIComponent(uri)}` })), { name: "Another wallet", app: "", href: uri }];

/** WalletConnect reads this to bring the wallet app forward when it has something to sign. */
export const rememberApp = (name: string, app: string) => {
  try {
    if (app) localStorage.setItem("WALLETCONNECT_DEEPLINK_CHOICE", JSON.stringify({ href: app, name }));
    else localStorage.removeItem("WALLETCONNECT_DEEPLINK_CHOICE");
  } catch {
    /* storage blocked: the visitor opens the wallet app by hand */
  }
};
