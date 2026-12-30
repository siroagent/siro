// Phone browsers have no wallet extensions, and a wallet app is only reachable from its own built-in browser.

/** iPadOS reports itself as a Mac, so a Mac with a touch screen counts too. */
export const isPhone = (ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints) => /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

/** Opens a page in MetaMask's browser, or its store page when the app is missing.
 *  https://docs.metamask.io/metamask-connect/evm/guides/metamask-exclusive/use-deeplinks/ */
export const metamaskLink = (href: string) => {
  const u = new URL(href);
  return `https://link.metamask.io/dapp/${u.host}${u.pathname}${u.search}`;
};
