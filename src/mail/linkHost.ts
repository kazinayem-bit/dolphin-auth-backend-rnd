/**
 * Puts the link on the custom domain. Auth0 builds ticket links on the tenant domain, but the
 * custom screens (advanced rendering) only work on the custom domain. The path and ticket stay
 * the same. Without a custom domain the link is returned unchanged.
 */
export function onCustomDomain(link: string, customDomain: string | undefined): string {
    if (!customDomain) return link;
    const url = new URL(link);
    url.host = customDomain;
    return url.toString();
}
