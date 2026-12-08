/**
 * Links from outside the app. A product link is the website's, `https://<site>/products/12`
 * (what «Поделиться» sends): Android opens it here when the app is installed (app.json's
 * intent filter, verified by the site's /.well-known/assetlinks.json), and so does iOS
 * (Universal Links: app.json's `associatedDomains`, the site's
 * /.well-known/apple-app-site-association); it becomes the app's product screen,
 * `/product/12`. Any other link stays as it is.
 *
 * The product screen lives in every tab (see (tabs)/(...)/_layout.tsx), and a link that opens the
 * app cold doesn't say which: the router took the last one, «Профиль», and «назад» led there. So a
 * link goes to the catalog tab: back is the catalog, with the tab bar under the product.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const pathname = path.startsWith("/") ? path : new URL(path).pathname;
    const product = /^\/products\/(\d+)\/?$/.exec(pathname);
    return product ? `/(tabs)/(catalog)/product/${product[1]}` : path;
  } catch {
    return path;
  }
}
