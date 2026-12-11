function notFoundHtml() {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>آکادمی بیوانفورماتیک ایران</title>
  <link href="https://cdn.jsdelivr.net/gh/rastikerdar/vazirmatn@v33.003/Vazirmatn-font-face.css" rel="stylesheet" />
  <style>
    body { margin: 0; font-family: Vazirmatn, Tahoma, sans-serif; background: #f6f7f9; color: #111827; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 480px; background: #fff; border: 1px solid #e5e7eb; border-radius: 16px; padding: 32px; text-align: center; box-shadow: 0 8px 30px rgba(0,0,0,0.05); }
    h1 { font-size: 19px; margin: 0 0 10px; }
    p { font-size: 14px; color: #4b5563; line-height: 1.8; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>این گزارش در دسترس نیست</h1>
    <p>لطفاً از طریق لینک مستقیم همان خبر وارد صفحه شوید.</p>
  </div>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname.startsWith("/r/") || url.pathname.startsWith("/n/"))) {
      const slug = decodeURIComponent(url.pathname.slice(3)).replace(/[^a-zA-Z0-9._-]/g, "");
      if (slug && env.CHAT_MEMORY) {
        const htmlPage = await env.CHAT_MEMORY.get(`news_page:${slug}`);
        if (htmlPage) {
          return new Response(htmlPage, {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "public, max-age=3600",
            },
          });
        }
      }
    }
    return new Response(notFoundHtml(), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  },
};
