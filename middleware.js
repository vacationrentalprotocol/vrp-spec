// Markdown for agents (Accept: text/markdown).
//
// The site is static, and on Vercel a static file wins over a rewrite, so a
// rewrite in vercel.json cannot answer "/" with Markdown. This Routing
// Middleware runs only on the paths in config.matcher. When the request's
// Accept header prefers text/markdown, it answers with the Markdown twin that
// is already published: "/" -> /llms.txt, /spec/<name> -> /spec/<name>.md,
// /docs/<path> -> /docs/<path>.md. Every other request passes through
// untouched, and so does a request whose twin is missing. No dependencies.

export const config = {
  matcher: ["/", "/spec/:path*", "/docs/:path*"],
};

// True when text/markdown is acceptable (q > 0) and weighs at least as much
// as text/html. A browser sends text/html without text/markdown and gets HTML.
export function prefersMarkdown(accept) {
  if (!accept) return false;
  let md = -1;
  let html = -1;
  for (const part of accept.split(",")) {
    const [type, ...params] = part.trim().toLowerCase().split(";");
    let q = 1;
    for (const p of params) {
      const [k, v] = p.trim().split("=");
      if (k === "q") q = Number.parseFloat(v);
    }
    if (!Number.isFinite(q)) q = 0;
    if (type === "text/markdown") md = Math.max(md, q);
    if (type === "text/html") html = Math.max(html, q);
  }
  return md > 0 && md >= html;
}

// The published Markdown twin for a path, or null when there is none.
export function markdownTwin(pathname) {
  if (pathname === "/") return "/llms.txt";
  if (pathname.endsWith(".md") || pathname.endsWith("/")) return null;
  const m = pathname.match(/^\/(spec|docs)\/([a-z0-9][a-z0-9._/-]*)$/i);
  if (!m || m[2].includes("..") || /\.(md|json|jsonld|html|txt|xml|svg|png|jpg|css|js|mjs)$/i.test(m[2])) return null;
  return `/${m[1]}/${m[2]}.md`;
}

export default async function middleware(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return;
  if (!prefersMarkdown(request.headers.get("accept"))) return;
  const url = new URL(request.url);
  const twin = markdownTwin(url.pathname);
  if (!twin) return;
  const upstream = await fetch(new URL(twin, url.origin), { headers: { accept: "text/plain" } });
  if (!upstream.ok) return;
  const body = await upstream.text();
  const canonical = `https://vacationrentalprotocol.com${url.pathname === "/" ? "/" : url.pathname}`;
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Vary": "Accept",
      "Link": `<${canonical}>; rel="canonical"`,
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
      "X-Markdown-Source": twin,
    },
  });
}
