export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const gameUrl = `${url.origin}/game`;

    // 0) Telegram Mini App: Brain & Memory Games at /game
    if (request.method === "GET" && url.pathname === "/game") {
      return new Response(getBrainGameHtml(), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    // 0.5) Public Full-Article Persian News HTML Viewer (/r/<slug> or /n/<slug>) — single article only, NO public archive
    if (request.method === "GET" && (url.pathname.startsWith("/r/") || url.pathname.startsWith("/n/"))) {
      const slug = decodeURIComponent(url.pathname.slice(3)).replace(/[^a-zA-Z0-9._-]/g, "");
      if (!slug || !env.CHAT_MEMORY) {
        return new Response(renderNewsNotFoundHtml(), {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
      const htmlPage = await env.CHAT_MEMORY.get(`news_page:${slug}`);
      if (!htmlPage) {
        return new Response(renderNewsNotFoundHtml(), {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
      return new Response(htmlPage, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    // Owner-only archive (/news requires ?token=... or X-Publish-Token; public visitors get 404)
    if (request.method === "GET" && (url.pathname === "/news" || url.pathname === "/news/")) {
      const authorizedArchive = await isValidNewsPublishRequest(request, env, true);
      if (!authorizedArchive) {
        return new Response(renderNewsNotFoundHtml(), {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
      let items = [];
      if (env.CHAT_MEMORY) {
        try {
          const rawIdx = await env.CHAT_MEMORY.get("news_page_index");
          if (rawIdx) items = JSON.parse(rawIdx);
        } catch (_) {}
      }
      return new Response(renderNewsArchiveHtml(Array.isArray(items) ? items : [], url.origin), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/news-page") {
      if (!env.CHAT_MEMORY) {
        return new Response(JSON.stringify({ ok: false, error: "CHAT_MEMORY KV is not bound" }), {
          status: 500,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      const authorized = await isValidNewsPublishRequest(request, env);
      if (!authorized) {
        return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      try {
        const body = await request.json();
        const htmlContent = String(body?.html || "").trim();
        if (!htmlContent || htmlContent.length < 150 || htmlContent.length > 400000) {
          return new Response(JSON.stringify({ ok: false, error: "Invalid HTML payload size" }), {
            status: 400,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        const rawSlug = String(body?.slug || "").trim().replace(/[^a-zA-Z0-9._-]/g, "");
        const slug = rawSlug || `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        await env.CHAT_MEMORY.put(`news_page:${slug}`, htmlContent, { expirationTtl: 31536000 });

        try {
          const rawIdx = await env.CHAT_MEMORY.get("news_page_index");
          let idxList = rawIdx ? JSON.parse(rawIdx) : [];
          if (!Array.isArray(idxList)) idxList = [];
          idxList = idxList.filter((it) => it?.slug !== slug);
          idxList.unshift({
            slug,
            title: String(body?.title || "گزارش کامل خبر علمی").slice(0, 200),
            category: String(body?.category || "بیوانفورماتیک و زیست‌فناوری").slice(0, 80),
            summary: String(body?.summary || "").slice(0, 260),
            source_url: String(body?.source_url || "").slice(0, 400),
            published_at: String(body?.published_at || new Date().toISOString().slice(0, 10)).slice(0, 40),
          });
          await env.CHAT_MEMORY.put("news_page_index", JSON.stringify(idxList.slice(0, 60)), { expirationTtl: 31536000 });
        } catch (_) {}

        const publicBase = String(env.PUBLIC_NEWS_URL || "").trim().replace(/\/+$/, "") || url.origin;
        return new Response(
          JSON.stringify({ ok: true, slug, url: `${publicBase}/r/${slug}` }),
          { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e?.message || "Bad JSON" }), {
          status: 400,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
    }

    // 1) One-click webhook setup route
    if (request.method === "GET" && url.pathname === "/setup") {
      if (!env.TELEGRAM_BOT_TOKEN) {
        return new Response("Missing TELEGRAM_BOT_TOKEN secret in Cloudflare.", { status: 500 });
      }
      const webhookUrl = `${url.origin}/webhook`;
      const tgResp = await fetch(
        `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: webhookUrl, drop_pending_updates: true }),
        }
      );
      const data = await tgResp.json();
      const [moradiRef, cmdSync] = await Promise.all([
        loadMoradiVoiceRef(env),
        registerTelegramCommands(env.TELEGRAM_BOT_TOKEN, env),
      ]);
      return new Response(
        JSON.stringify(
          {
            webhookUrl,
            gameUrl,
            gemini_keys_configured: getGeminiKeys(env).length,
            apinex_configured: getApinexKeys(env).length > 0,
            apinex_keys_count: getApinexKeys(env).length,
            groq_configured: Boolean(env.GROQ_API_KEY),
            workers_ai_bound: Boolean(env.AI),
            kv_memory_bound: Boolean(env.CHAT_MEMORY),
            moradi_voice_samples: moradiRef?.samples?.length || 0,
            commands_registered: cmdSync.ok,
            telegram: data,
          },
          null,
          2
        ),
        { headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    // 1.5) Non-destructive Webhook diagnostic route
    if (request.method === "GET" && url.pathname === "/webhookinfo") {
      if (!env.TELEGRAM_BOT_TOKEN) return new Response("Missing TELEGRAM_BOT_TOKEN", { status: 500 });
      const infoResp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getWebhookInfo`);
      const info = await infoResp.json();
      return new Response(JSON.stringify(info, null, 2), { headers: { "Content-Type": "application/json; charset=utf-8" } });
    }

    if (request.method === "GET") {
      return new Response("آکادمی بیوانفورماتیک ایران | پایگاه انتشار گزارش‌های تخصصی", {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    let chatId = "";
    try {
      const update = await request.json();
      if (update.callback_query) {
        await handleCallbackQuery(env, update.callback_query, gameUrl);
        return new Response("OK", { status: 200 });
      }
      const message = update.message || update.edited_message;
      const incomingAudio = extractAudioInfo(message);
      const incomingImage = extractImageInfo(message);
      const fwdInfo = extractForwardInfo(message);
      const docName = String(message?.document?.file_name || "").toLowerCase();
      const incomingJsonDoc =
        message?.document?.file_id && (docName.endsWith(".json") || String(message?.document?.mime_type || "").includes("json"))
          ? message.document
          : null;
      const rawMsgText = (message?.text || message?.caption || "").trim();
      if (!message || (!rawMsgText && !incomingAudio && !incomingImage && !incomingJsonDoc)) {
        return new Response("OK", { status: 200 });
      }

      chatId = String(message.chat.id);
      const fromId = message.from?.id ? String(message.from.id) : "";
      const isGroup = message.chat.type === "group" || message.chat.type === "supergroup";
      const rawAllowed = String(env.ALLOWED_CHAT_ID || "").trim();
      const allowedList = rawAllowed.split(",").map((s) => s.trim()).filter(Boolean);
      const text = rawMsgText;

      // Owner-only /id helper (sends group ID privately to owner's PV so config never leaks in group)
      if (/^\/id(@\w+)?$/i.test(text)) {
        if (!rawAllowed || rawAllowed === "*" || allowedList.includes(fromId) || allowedList.includes(chatId)) {
          const suggested = allowedList.includes(chatId)
            ? rawAllowed
            : [...new Set([...allowedList, chatId])].join(",");
          const idHtml = `🆔 آیدی این چت: <code>${chatId}</code>\n\nبرای فعال شدن ربات در این گروه، مقدار <b>ALLOWED_CHAT_ID</b> را در کلودفلر به این صورت بگذارید:\n<code>${escapeHtml(suggested)}</code>`;
          let deliveredPrivately = false;
          if (isGroup && fromId) {
            const pvRes = await sendTelegram(env.TELEGRAM_BOT_TOKEN, fromId, idHtml);
            if (pvRes?.ok) deliveredPrivately = true;
          }
          if (!deliveredPrivately && !isGroup) {
            await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, idHtml, null, message.message_id);
          }
        }
        return new Response("OK", { status: 200 });
      }

      if (rawAllowed && rawAllowed !== "*" && !allowedList.includes(chatId)) {
        if (!isGroup) {
          await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, "⛔ این ربات خصوصی است.");
        }
        return new Response("OK", { status: 200 });
      }

      // Group gating: respond automatically to voice/audio, images, OR forwarded channel posts OR when commanded, replied to bot, mentioned, or triggered
      if (isGroup && !incomingAudio && !incomingImage && !fwdInfo?.isChannel) {
        const hasCmd = text.startsWith("/");
        const isReplyToBot = Boolean(message.reply_to_message?.from?.is_bot);
        const hasMention = (message.entities || []).some((e) => e.type === "mention");
        const startsBotWord = /^(ربات|بات|بازی|سرگرمی|خبر|اخبار|خبرهای|امروز|آموزش|پست)(?=\s|$|[!؟،.])/i.test(text);
        if (!hasCmd && !isReplyToBot && !hasMention && !startsBotWord) {
          return new Response("OK", { status: 200 });
        }
        if (hasMention && !hasCmd && !isReplyToBot) {
          const meResp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`);
          const meData = meResp.ok ? await meResp.json() : null;
          const botUser = meData?.result?.username ? `@${meData.result.username.toLowerCase()}` : "";
          if (botUser && !text.toLowerCase().includes(botUser)) {
            return new Response("OK", { status: 200 });
          }
        }
      }

      const forceNews = /^\/(news|خبر)(?=\s|$)/i.test(text);
      const forceEdu = /^\/(edu|آموزش)(?=\s|$)/i.test(text);
      const forceHamfekrCmd = /^\/(hamfekr|council|همفکر)(?=\s|$)/i.test(text);
      const forcePollCmd = /^\/(poll)(@\w+)?(?:\s|$)/i.test(text);

      const cleanText = text
        .replace(/@[A-Za-z0-9_]+/g, "")
        .replace(/^\/(news|edu|ask|hamfekr|council|poll|خبر|آموزش|همفکر|new|reset)(?=\s|$)/i, "")
        .replace(/^(ربات|بات)(?=\s|$)\s*/i, "")
        .trim();

      const gameMarkup = {
        inline_keyboard: [
          [
            isGroup
              ? { text: "🧠 بازی تقویت حافظه تا آماده شدن خبرها", url: gameUrl }
              : { text: "🧠 بازی تقویت حافظه تا آماده شدن خبرها", web_app: { url: gameUrl } },
          ],
        ],
      };

      // Reset conversation memory
      if (/^\/(new|reset)(@\w+)?$/i.test(text) || /^(موضوع جدید|بحث جدید|شروع جدید|چت جدید)[!؟.\s]*$/i.test(cleanText)) {
        await clearChatMemory(env, chatId);
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "✨ گفت‌وگوی جدید باز شد!\nموضوع یا ایده‌ای که می‌خوای رویش کار کنیم رو بفرست تا با هم بسازیمش.",
          null,
          isGroup ? message.message_id : null
        );
        return new Response("OK", { status: 200 });
      }

      // Mini-game shortcut
      if (/^\/game(@\w+)?$/i.test(text) || cleanText === "بازی" || cleanText === "سرگرمی" || cleanText === "بازی فکری") {
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "🧠 <b>باشگاه تقویت حافظه و تمرکز آکادمی</b>\n\nدکمه زیر را بزنید تا ۳ بازی فکری (ماتریس حافظه، دنباله DNA و تست سرعت رنگ) باز شود:",
          gameMarkup,
          isGroup ? message.message_id : null
        );
        return new Response("OK", { status: 200 });
      }

      // STRICT GROUP PRIVACY GUARD: Admin/internal commands, menus, AI status, & course/voice settings work ONLY in private chat (PV)
      const isPrivateOnlyCmd =
        /^\/(start|help|menu|commands|status|models|apinex|hamfekr|council|course|setcourse|clearcourse|setmoradi|setvoice|clearmoradi|poll)(@\w+)?(?:\s|$)/i.test(text) ||
        /^(منو|منوی\s*ربات|دستورات|لیست\s*دستورات|امکانات|راهنما|وضعیت|وضعیت\s*سرور|مدل[‌ ]?ها|لیست\s*مدل|وضعیت\s*مدل[‌ ]?ها|مدل[‌ ]?های\s*همفکر|حالت\s*همفکر\s*(?:روشن|خاموش|فعال|غیرفعال)|همفکر\s*(?:روشن|خاموش)|لیست\s*سرفصل|سرفصل[‌ ]?های\s*دوره|دوره[‌ ]?های\s*آکادمی|ثبت\s*صدای|نمونه\s*صدای)/i.test(cleanText);
      if (isGroup && isPrivateOnlyCmd) {
        return new Response("OK", { status: 200 });
      }

      // GitHub Actions live status diagnostic (/status) — PV only
      if (/^\/status(@\w+)?$/i.test(text) || /^(وضعیت|وضعیت سرور|چرا گیر کرد|تست سرور)[!؟.\s]*$/i.test(cleanText)) {
        await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
        const statusHtml = await checkGitHubActionsStatus(env);
        await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, statusHtml, null, isGroup ? message.message_id : null);
        return new Response("OK", { status: 200 });
      }

      // APInex & Co-Thinker AI Roster Status (/models, /apinex)
      if (/^\/(models|apinex)(@\w+)?$/i.test(text) || /^(مدل[‌ ]?ها|لیست\s*مدل|وضعیت\s*مدل[‌ ]?ها|مدل[‌ ]?های\s*همفکر)[!؟.\s]*$/i.test(cleanText)) {
        await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
        const rosterHtml = await checkApinexStatusHtml(env, chatId);
        await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, rosterHtml, null, isGroup ? message.message_id : null);
        return new Response("OK", { status: 200 });
      }

      // Co-Thinker Council Toggle (/hamfekr on|off|status)
      if (
        (forceHamfekrCmd && /^(on|off|روشن|خاموش|فعال|غیرفعال)?$/i.test(cleanText) && !message.reply_to_message) ||
        /^(حالت\s*همفکر\s*(?:روشن|خاموش|فعال|غیرفعال)|همفکر\s*(?:روشن|خاموش))[!؟.\s]*$/i.test(cleanText)
      ) {
        const memCur = await loadChatMemory(env, chatId);
        const turnOn = /(on|روشن|فعال)/i.test(cleanText) && !/(off|خاموش|غیرفعال)/i.test(cleanText);
        const turnOff = /(off|خاموش|غیرفعال)/i.test(cleanText);
        if (turnOn || turnOff) {
          await saveChatMemory(env, chatId, memCur.history, memCur.last_draft, turnOn);
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            turnOn
              ? "🤝 <b>حالت «شورای همفکر چندمدله» برای این چت روشن شد!</b>\n\nاز این لحظه هر پیام، سؤال، عکس یا بسته فورواردشده بفرستی، چند هوش مصنوعی (Gemini 4 + DeepSeek V4.1 + GPT 6 + جمع‌بندی Claude 4.6) هم‌زمان با هم همفکری می‌کنند و پخته‌ترین جواب واحد را می‌دهند.\n\n• برای برگشت به حالت سریع: <code>/hamfekr off</code>"
              : "⚡ <b>حالت همفکری دائمی خاموش شد</b> (حالت سریع با چرخش خودکار روی APInex + Gemini فعال است).\n\nهر وقت برای یک موضوع خاص همفکری چندمدله خواستی، کافی است اول پیام بنویسی <code>/hamfekr</code> یا بگویی «با همفکری ...».",
            null,
            isGroup ? message.message_id : null
          );
          return new Response("OK", { status: 200 });
        }
        const curState = memCur.hamfekr_mode ? "🟢 <b>روشن (همیشه شورای چندمدله)</b>" : "⚪️ <b>خاموش (حالت سریع + همفکری درخواستی)</b>";
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `🤝 <b>شورای همفکر چندمدله (APInex + Gemini)</b>\nوضعیت فعلی این چت: ${curState}\n\n` +
            "• <code>/hamfekr on</code> — روشن کردن همفکری دائمی برای همه پیام‌ها\n" +
            "• <code>/hamfekr off</code> — برگشت به حالت سریع تک‌مدل\n" +
            "• <code>/hamfekr سؤالت...</code> (یا ریپلای روی پیام) — همفکری فوری روی همان مورد\n" +
            "• <code>/models</code> — مشاهده مدل‌های رایگان فعال APInex",
          null,
          isGroup ? message.message_id : null
        );
        return new Response("OK", { status: 200 });
      }

      // Live Academy Course Knowledge Commands (/course, /setcourse, /clearcourse)
      if (/^\/course(@\w+)?$/i.test(text) || /^(لیست\s*سرفصل|سرفصل[‌ ]?های\s*دوره|دوره[‌ ]?های\s*آکادمی)[!؟.\s]*$/i.test(cleanText)) {
        await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
        const kb = await fetchAcademyCourses(env);
        const summaryHtml = formatAcademyOverviewHtml(kb);
        await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, summaryHtml, null, isGroup ? message.message_id : null);
        return new Response("OK", { status: 200 });
      }

      if (/^\/clearcourse(@\w+)?$/i.test(text)) {
        if (env.CHAT_MEMORY) {
          await env.CHAT_MEMORY.delete("kb:academy_courses_custom");
          await env.CHAT_MEMORY.delete("kb:academy_courses_v1");
        }
        await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, "🧹 یادداشت‌های سفارشی دوره پاک شد و دانش پایه از گیت‌هاب مجدداً بارگذاری می‌شود.", null, isGroup ? message.message_id : null);
        return new Response("OK", { status: 200 });
      }

      const setCourseMatch = text.match(/^\/setcourse(?:@\w+)?(?:\s+([\s\S]+))?$/i) ||
        cleanText.match(/^(?:ذخیره\s*اطلاعات\s*دوره|به\s*اطلاعات\s*دوره\s*اضافه\s*کن|آپدیت\s*اطلاعات\s*دوره)[:\s\n]*([\s\S]*)$/i);
      if (setCourseMatch) {
        const inlineNote = (setCourseMatch[1] || "").trim();
        const repliedNote = (message.reply_to_message?.text || message.reply_to_message?.caption || "").trim();
        const noteToSave = inlineNote || repliedNote;
        if (!noteToSave || noteToSave.length < 10) {
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            "📝 برای ثبت اطلاعات جدید یا تکمیلی دوره‌ها (مثل دوره سرطان، تاریخ شروع، کد تخفیف یا تغییر استاد)، پیام را بنویسید یا روی پیام/رونوشت ویس ریپلای بزنید و بنویسید:\n<code>/setcourse متن اطلاعات جدید...</code>",
            null,
            isGroup ? message.message_id : null
          );
          return new Response("OK", { status: 200 });
        }
        const savedCount = await appendCustomCourseNote(env, noteToSave);
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `✅ <b>اطلاعات جدید دوره در حافظه آکادمی ذخیره شد!</b>\n📚 تعداد یادداشت‌های تکمیلی فعال: <b>${toPersianDigits(savedCount)}</b>\n\nاز این لحظه در تولید محتوا، پاسخ‌گویی و ساخت اسلایدها این اطلاعات هم لحاظ می‌شود.`,
          null,
          isGroup ? message.message_id : null
        );
        return new Response("OK", { status: 200 });
      }

      // Moradi speaker reference registration (/setmoradi, /setvoice, /clearmoradi, or private JSON bundle upload)
      const repliedJsonDoc =
        message.reply_to_message?.document?.file_id &&
        String(message.reply_to_message.document.file_name || "").toLowerCase().endsWith(".json")
          ? message.reply_to_message.document
          : null;
      const autoMoradiJson = Boolean(incomingJsonDoc && docName.includes("moradi") && !isGroup);
      const isSetMoradiCmd =
        autoMoradiJson ||
        /^\/(setmoradi|setvoice)(@\w+)?(?:\s|$)/i.test(text) ||
        /^(ثبت\s*صدای\s*(?:اقای|آقای)?\s*مرادی|نمونه\s*صدای\s*(?:اقای|آقای)?\s*مرادی)$/i.test(cleanText);
      if (isSetMoradiCmd) {
        const jsonDoc = incomingJsonDoc || repliedJsonDoc;
        if (jsonDoc) {
          if (isGroup) {
            await sendTelegram(
              env.TELEGRAM_BOT_TOKEN,
              chatId,
              "🔒 برای حفظ محرمانگی، فایل بسته صدا را فقط در <b>چت خصوصی خود ربات</b> بفرستید (نه داخل گروه)، و بعد از تأیید می‌توانید پیامش را هم پاک کنید.",
              null,
              message.message_id
            );
            return new Response("OK", { status: 200 });
          }
          if (!env.CHAT_MEMORY) {
            await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, "⚠️ حافظه <code>CHAT_MEMORY</code> (KV) در کلودفلر متصل نیست.");
            return new Response("OK", { status: 200 });
          }
          await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
          try {
            const gf = await fetch(
              `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(jsonDoc.file_id)}`,
              { signal: AbortSignal.timeout(8000) }
            );
            const gfData = gf.ok ? await gf.json() : null;
            const fp = gfData?.result?.file_path;
            if (!fp) throw new Error("دریافت مسیر فایل از تلگرام ناموفق بود.");
            const dl = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fp}`, { signal: AbortSignal.timeout(15000) });
            if (!dl.ok) throw new Error(`HTTP ${dl.status}`);
            const parsed = await dl.json();
            const validSamples = (Array.isArray(parsed?.samples) ? parsed.samples : [])
              .filter((s) => s?.b64 && typeof s.b64 === "string")
              .slice(0, 6);
            if (!validSamples.length) throw new Error("فایل JSON فاقد نمونه صدای معتبر است.");
            await env.CHAT_MEMORY.put("voice_ref:moradi", JSON.stringify(validSamples));
            await sendTelegram(
              env.TELEGRAM_BOT_TOKEN,
              chatId,
              `✅ <b>${toPersianDigits(validSamples.length)} نمونه صدای چندتناژی آقای مرادی با موفقیت و به‌صورت کاملاً خصوصی در حافظه کلودفلر (KV) ذخیره شد!</b>\n\n` +
                "🔒 هیچ فایل صوتی در گیت‌هاب ذخیره نشده است. برای امنیت بیشتر، الان می‌توانید همین فایل JSON را از تاریخچه چت تلگرام هم پاک (Delete) کنید — ربات صدا را در حافظه خصوصی کلودفلر نگه می‌دارد!\n\n" +
                "🎙 از این لحظه در چت خصوصی و گروه‌های مجاز، هر وقت ویسی از آقای مرادی ارسال یا فوروارد کنید، خودکار تشخیص داده می‌شود و به دستورش عمل می‌کند."
            );
          } catch (e) {
            await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ خطا در خواندن بسته صدای آقای مرادی:\n<code>${escapeHtml(e?.message || String(e))}</code>`);
          }
          return new Response("OK", { status: 200 });
        }

        const refAudio = incomingAudio || extractAudioInfo(message.reply_to_message);
        if (!refAudio) {
          const existingRef = await loadMoradiVoiceRef(env);
          const count = existingRef?.samples?.length || 0;
          const statusNote = count
            ? `\n\n📌 وضعیت فعلی: <b>${toPersianDigits(count)} نمونه صدای چندتناژی آقای مرادی</b> به‌صورت خصوصی در کلودفلر فعال است.`
            : "";
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            "🎙 <b>ثبت نمونه صدای آقای مرادی</b>\n\nفایل خصوصی <code>moradi_voice_refs_PRIVATE.json</code> را مستقیماً در پی‌وی ربات بفرستید، یا روی یک ویس واضح ریپلای بزنید:\n<code>/setmoradi</code>" +
              statusNote,
            null,
            isGroup ? message.message_id : null
          );
          return new Response("OK", { status: 200 });
        }
        if (!env.CHAT_MEMORY) {
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            "⚠️ حافظه <code>CHAT_MEMORY</code> (KV) در کلودفلر متصل نیست و نمی‌توان نمونه صدا را ذخیره کرد.",
            null,
            isGroup ? message.message_id : null
          );
          return new Response("OK", { status: 200 });
        }
        await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
        const dlRef = await downloadTelegramAudio(env, refAudio);
        if (!dlRef.ok) {
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `⚠️ خطا در دریافت فایل صوتی نمونه:\n<code>${escapeHtml(dlRef.error)}</code>`,
            null,
            isGroup ? message.message_id : null
          );
          return new Response("OK", { status: 200 });
        }
        if (dlRef.audioBuf.byteLength > 2500000) {
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            "⚠️ حجم فایل نمونه بیش از ۲.۵ مگابایت است؛ لطفاً یک ویس کوتاه‌تر (مثلاً ۱۰ تا ۳۰ ثانیه) از آقای مرادی ارسال کنید.",
            null,
            isGroup ? message.message_id : null
          );
          return new Response("OK", { status: 200 });
        }
        const refB64 = arrayBufferToBase64(dlRef.audioBuf);
        await saveMoradiVoiceRef(env, {
          label: "نمونه افزوده‌شده در تلگرام",
          b64: refB64,
          mimeType: dlRef.mimeType,
          duration: refAudio.duration || 0,
          saved_at: new Date().toISOString().slice(0, 10),
        });
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `✅ <b>نمونه صدای آقای مرادی با موفقیت ثبت شد!</b>\n\nاز این لحظه در چت خصوصی و گروه‌های مجاز، هر وقت ویسی از ایشان بفرستید یا فوروارد کنید:\n۱. خودکار تشخیص داده می‌شود و اعلام می‌کنم: «صدا تشخیص داده شد، این صدای آقای مرادی است.»\n۲. اگر در ویس دستوری باشد همان لحظه انجامش می‌دهم؛ و اگر فقط صحبت باشد، منظورشان را حدس می‌زنم و قبل از اجرا از شما می‌پرسم!\n\n🧹 برای حذف/تغییر نمونه صدا: <code>/clearmoradi</code>`,
          null,
          isGroup ? message.message_id : null
        );
        return new Response("OK", { status: 200 });
      }

      if (/^\/clearmoradi(@\w+)?$/i.test(text)) {
        await clearMoradiVoiceRef(env);
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "🧹 نمونه صدای ثبت‌شده آقای مرادی پاک شد.",
          null,
          isGroup ? message.message_id : null
        );
        return new Response("OK", { status: 200 });
      }

      // Advanced Interactive Menu & Help (/start, /help, /menu, /commands) — PV ONLY
      if (
        !isGroup &&
        (
          /^\/(start|help|menu|commands)(@\w+)?$/i.test(text) ||
          /^(سلام|راهنما|منو|منوی\s*ربات|دستورات|لیست\s*دستورات|امکانات)[!؟.\s]*$/i.test(cleanText)
        )
      ) {
        if (env.CHAT_MEMORY) {
          try {
            const synced = await env.CHAT_MEMORY.get("tg:commands_v3_pv_only");
            if (!synced) {
              const syncRes = await registerTelegramCommands(env.TELEGRAM_BOT_TOKEN, env);
              if (syncRes.ok) await env.CHAT_MEMORY.put("tg:commands_v3_pv_only", "1", { expirationTtl: 604800 });
            }
          } catch (_) {}
        }
        const menuPayload = await buildAdvancedMenuPayload(env, chatId, isGroup, gameUrl, "main");
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          menuPayload.html,
          menuPayload.replyMarkup,
          null
        );
        return new Response("OK", { status: 200 });
      }

      const rawReqText = cleanText || text;

      // Inspect reply_to_message (ignoring status/help/menu messages & detecting interactive ForceReply prompts)
      const replyMsg = message.reply_to_message;
      const replyAudio = extractAudioInfo(replyMsg);
      const replyImage = extractImageInfo(replyMsg);
      const replyRawText = (replyMsg?.text || replyMsg?.caption || "").trim();
      const isPromptHamfekr = replyRawText.startsWith("🤝 سؤال یا ایده برای شورای همفکر") || replyRawText.includes("سؤال یا ایده برای شورای همفکر:");
      const isPromptNews = replyRawText.startsWith("📰 جست‌وجوی خبر علمی موضوعی") || replyRawText.includes("جست‌وجوی خبر علمی موضوعی:");
      const isPromptSetCourse = replyRawText.startsWith("📝 ثبت اطلاعات جدید دوره") || replyRawText.includes("ثبت اطلاعات جدید دوره:");
      const isPromptPoll = replyRawText.startsWith("📊 ساخت نظرسنجی یا کوییز") || replyRawText.includes("ساخت نظرسنجی یا کوییز تلگرامی:");
      if (isPromptSetCourse && rawReqText && rawReqText.length >= 6) {
        const savedCount = await appendCustomCourseNote(env, rawReqText);
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `✅ <b>اطلاعات جدید دوره در حافظه آکادمی ذخیره شد!</b>\n📚 تعداد یادداشت‌های تکمیلی فعال: <b>${toPersianDigits(savedCount)}</b>`,
          null,
          isGroup ? message.message_id : null
        );
        return new Response("OK", { status: 200 });
      }
      const isStatusOrHelp = /^(⏳|✅|🎓 درخواست|📰 درخواست|📰 جست‌وجوی|📝 ثبت اطلاعات|🤝 سؤال یا ایده|📊 ساخت نظرسنجی|🤖 وضعیت هوش|🎛 منوی|👋 سلام|🧠|🤖 برای خبر|✨ گفت‌وگو|⛔|🎙 رونوشت|📥|🖼)/.test(replyRawText);
      const isContentReply = Boolean(replyRawText && replyRawText.length >= 25 && !isStatusOrHelp && !isPromptHamfekr && !isPromptNews && !isPromptSetCourse && !isPromptPoll);

      // 0.3) Triple-Engine Voice Transcription + Optional Moradi Speaker Recognition
      const activeAudio = incomingAudio || (replyAudio && /(تایپ|متن|بنویس|رونوشت|ترجمه|خلاصه|تبدیل|تشخیص|مرادی|transcribe|text)/i.test(rawReqText) ? replyAudio : null);
      if (activeAudio) {
        const processVoiceTask = async () => {
          try {
            await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
            const [memVoice, moradiRef] = await Promise.all([
              loadChatMemory(env, chatId),
              loadMoradiVoiceRef(env),
            ]);
            const res = await transcribeVoiceBeastMode(env, activeAudio, moradiRef);

            if (!res.ok) {
              await sendTelegram(
                env.TELEGRAM_BOT_TOKEN,
                chatId,
                `⚠️ خطا در تبدیل صدا به متن:\n<code>${escapeHtml(res.error || "خطای نامشخص")}</code>`,
                null,
                isGroup ? message.message_id : null
              );
              return;
            }

            // Case A: Mr. Moradi's voice was recognized!
            if (res.isMoradi) {
              await sendTelegram(
                env.TELEGRAM_BOT_TOKEN,
                chatId,
                `✅ <b>صدا تشخیص داده شد، این صدای آقای مرادی است.</b>\n\n🎙 <b>متن ویس:</b>\n${escapeHtml(res.transcript)}`,
                null,
                isGroup ? message.message_id : null
              );

              const userGaveExplicitTextTask = Boolean(
                rawReqText && !/^(تایپ|تایپش\s*کن|متن|متنش\s*رو\s*بده|متنشو\s*بده|بنویس|رونوشت|تشخیص|این\s*کیه|مرادی|transcribe)[!؟.\s]*$/i.test(rawReqText)
              );

              if (userGaveExplicitTextTask) {
                const [kbVoice, libVoice] = await Promise.all([fetchAcademyCourses(env), fetchBioinfoLibrary(env)]);
                const resolvedVoice = resolveKnowledgeSources({
                  queryText: rawReqText,
                  contextSeed: res.transcript.slice(0, 600),
                  kb: kbVoice,
                  lib: libVoice,
                });
                await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
                const updatedHist = [
                  ...memVoice.history,
                  { role: "user", text: `[ویس آقای مرادی]: ${res.transcript.slice(0, 1400)}\n[دستور همراه ویس]: ${rawReqText}` },
                ].slice(-14);
                const extraOut = await runConversationalCollab({
                  env,
                  userText: rawReqText,
                  history: updatedHist,
                  repliedMessage: res.transcript.slice(0, 3500),
                  matchedRepos: resolvedVoice.matchedRepos,
                  matchedCourseContext: resolvedVoice.courseContext,
                  knowledgeModeTag: resolvedVoice.modeTag,
                });
                await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, extraOut, null, isGroup ? message.message_id : null);
                await saveChatMemory(env, chatId, [...updatedHist, { role: "model", text: extraOut }].slice(-14), extraOut.length >= 120 ? extraOut : res.transcript);
                return;
              }

              await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
              const intentAnalysis = await analyzeMoradiTranscript(env, res.transcript);

              if (intentAnalysis.intent_type === "news_request") {
                const newsPrompt = intentAnalysis.execution_prompt_fa || res.transcript;
                const parsed = await parseNewsRequest(newsPrompt, env);
                const topicLabel = parsed.persian_topic || parsed.english_topic || "حوزه‌های منتخب";
                const reqDesc = `📰 طبق دستور آقای مرادی در ویس، درخواست <b>${toPersianDigits(parsed.count)} خبر</b> درباره <b>${escapeHtml(topicLabel)}</b> ثبت شد.`;
                const statusResp = await sendTelegram(
                  env.TELEGRAM_BOT_TOKEN,
                  chatId,
                  `${reqDesc}\n\n<code>[▓░░░░░░░░░] ۱۰٪</code>\nدر حال بیدار کردن سرور پردازش...`,
                  gameMarkup,
                  isGroup ? message.message_id : null
                );
                const statusMsgId = statusResp?.result?.message_id ? String(statusResp.result.message_id) : "";
                const triggered = await triggerGitHubWorkflow(env, {
                  topic: parsed.english_topic,
                  count: String(parsed.count),
                  custom_query: newsPrompt,
                  on_demand: "true",
                  reply_chat_id: chatId,
                  status_message_id: statusMsgId,
                  game_url: gameUrl,
                  mode: "news",
                  edu_images: "false",
                  reply_context: "",
                  aspect_ratio: "post",
                  design_spec: "",
                });
                await finalizeDispatchStatus(env.TELEGRAM_BOT_TOKEN, chatId, statusMsgId, reqDesc, triggered, gameMarkup);
                const nextHist = [
                  ...memVoice.history,
                  { role: "user", text: `[ویس آقای مرادی — درخواست خبر]: ${res.transcript.slice(0, 1200)}` },
                  { role: "model", text: `درخواست ${parsed.count} خبر درباره ${topicLabel} به سرور ارسال شد.` },
                ].slice(-14);
                await saveChatMemory(env, chatId, nextHist, res.transcript);
                return;
              }

              if (intentAnalysis.intent_type === "direct_action") {
                let courseNoteBanner = "";
                if (intentAnalysis.should_save_course_note && env.CHAT_MEMORY) {
                  const savedCount = await appendCustomCourseNote(env, res.transcript);
                  courseNoteBanner = `📌 <i>این نکته در حافظه دوره آکادمی هم ذخیره شد (تعداد کل: ${toPersianDigits(savedCount)}).</i>\n\n`;
                }
                const [kbVoice, libVoice] = await Promise.all([
                  fetchAcademyCourses(env),
                  /(منابع|منبع|ریپو|گیت[‌ ]?هاب|ابزار|لینک|کتابخانه|سایر|بقیه|خارج|ترکیب)/i.test(res.transcript)
                    ? fetchBioinfoLibrary(env)
                    : Promise.resolve(null),
                ]);
                const resolvedVoice = resolveKnowledgeSources({
                  queryText: `${res.transcript} ${intentAnalysis.execution_prompt_fa || ""}`,
                  contextSeed: res.transcript.slice(0, 600),
                  kb: kbVoice,
                  lib: libVoice,
                });
                const autoPrompt =
                  `این متن از ویس آقای مرادی (مدیر اتحاد/آکادمی) است. مستقیماً و بدون مقدمه اضافه، دستور داخل ویس را اجرا کن:\n` +
                  `«${res.transcript}»` +
                  (intentAnalysis.execution_prompt_fa ? `\n\nهدف مشخص‌شده: ${intentAnalysis.execution_prompt_fa}` : "");
                const autoOut = await runConversationalCollab({
                  env,
                  userText: autoPrompt,
                  history: memVoice.history,
                  repliedMessage: "",
                  matchedRepos: resolvedVoice.matchedRepos,
                  matchedCourseContext: resolvedVoice.courseContext,
                  knowledgeModeTag: resolvedVoice.modeTag,
                });
                const finalOut = `${courseNoteBanner}${autoOut}`;
                await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, finalOut, null, isGroup ? message.message_id : null);
                const nextHist = [
                  ...memVoice.history,
                  { role: "user", text: `[ویس آقای مرادی]: ${res.transcript.slice(0, 1400)}` },
                  { role: "model", text: finalOut },
                ].slice(-14);
                await saveChatMemory(env, chatId, nextHist, finalOut.length >= 120 ? finalOut : res.transcript);
                return;
              }

              const inferredSummary = intentAnalysis.action_summary_fa || "آماده‌سازی متن یا جمع‌بندی اجرایی بر اساس صحبت‌های آقای مرادی";
              const askMsg =
                `🤔 <b>در این ویس دستور مستقیمی نبود، ولی به نظر می‌رسه منظور آقای مرادی این کاره:</b>\n\n` +
                `🎯 ${escapeHtml(inferredSummary)}\n\n` +
                `اگه همینو می‌خوای انجام بدم، یه <b>«آره»</b> یا <b>«بریم»</b> بگو تا بریم تو کارش! (یا اگر چیز دیگه‌ای مدنظرته، همونو بگو.)`;
              await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, askMsg, null, isGroup ? message.message_id : null);
              const pendingHist = [
                ...memVoice.history,
                { role: "user", text: `[ویس آقای مرادی (بدون دستور مستقیم)]: ${res.transcript.slice(0, 1800)}` },
                {
                  role: "model",
                  text: `${askMsg}\n\n[پیشنهاد اجرایی ذخیره‌شده برای تأیید کاربر: ${intentAnalysis.execution_prompt_fa || inferredSummary}]`,
                },
              ].slice(-14);
              await saveChatMemory(env, chatId, pendingHist, res.transcript);
              return;
            }

            // Case B: Other people's voice (or reference not set) — transcribe cleanly
            const langTag = res.language ? ` | 🌍 زبان: <b>${escapeHtml(res.language)}</b>` : "";
            const durTag = res.durationSec ? ` | ⏱ ${toPersianDigits(Math.round(res.durationSec))} ثانیه` : "";
            const engTag = !isGroup && res.enginesUsed?.length ? `\n⚙️ موتور: <code>${escapeHtml(res.enginesUsed.join(" + "))}</code>` : "";
            const headerHtml = `🎙 <b>رونوشت دقیق ویس</b>${langTag}${durTag}${engTag}\n\n`;

            await sendTelegram(
              env.TELEGRAM_BOT_TOKEN,
              chatId,
              `${headerHtml}${escapeHtml(res.transcript)}`,
              null,
              isGroup ? message.message_id : null
            );

            const updatedHist = [
              ...memVoice.history,
              { role: "user", text: `[ویس کاربر — ${res.language || "خودکار"}]: ${res.transcript.slice(0, 1200)}${rawReqText ? `\n[دستور همراه ویس]: ${rawReqText}` : ""}` },
              { role: "model", text: res.transcript },
            ].slice(-14);
            await saveChatMemory(env, chatId, updatedHist, res.transcript);

            const wantsOnlyTranscribe = !rawReqText || /^(تایپ|تایپش\s*کن|متن|متنش\s*رو\s*بده|متنشو\s*بده|بنویس|رونوشت|transcribe)[!؟.\s]*$/i.test(rawReqText);
            if (!wantsOnlyTranscribe) {
              const kbVoice = await fetchAcademyCourses(env);
              const libVoice = await fetchBioinfoLibrary(env);
              const resolvedVoice = resolveKnowledgeSources({
                queryText: rawReqText,
                contextSeed: res.transcript.slice(0, 600),
                kb: kbVoice,
                lib: libVoice,
              });
              await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
              const extraOut = await runConversationalCollab({
                env,
                userText: rawReqText,
                history: updatedHist,
                repliedMessage: res.transcript.slice(0, 3500),
                matchedRepos: resolvedVoice.matchedRepos,
                matchedCourseContext: resolvedVoice.courseContext,
                knowledgeModeTag: resolvedVoice.modeTag,
              });
              await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, extraOut, null, isGroup ? message.message_id : null);
              const nextHist = [...updatedHist, { role: "model", text: extraOut }].slice(-14);
              await saveChatMemory(env, chatId, nextHist, extraOut.length >= 120 ? extraOut : res.transcript);
            }
          } catch (voiceErr) {
            if (chatId && env.TELEGRAM_BOT_TOKEN) {
              await sendTelegram(
                env.TELEGRAM_BOT_TOKEN,
                chatId,
                `⚠️ خطا در پردازش ویس:\n<code>${escapeHtml(voiceErr?.message || String(voiceErr))}</code>`,
                null,
                isGroup ? message.message_id : null
              ).catch(() => null);
            }
          }
        };

        if (ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(processVoiceTask());
        } else {
          await processVoiceTask();
        }
        return new Response("OK", { status: 200 });
      }

      const mem = await loadChatMemory(env, chatId);
      const naturalHamfekr = /(با\s*همفکری|همفکری\s*کن|همفکری\s*بگیر|شورای\s*همفکر|نظر\s*چند\s*(?:هوش|مدل)|چند\s*مدل\s*با\s*هم|مشورت\s*مدل)/i.test(rawReqText);
      const useHamfekr = !isGroup && Boolean(forceHamfekrCmd || isPromptHamfekr || naturalHamfekr || mem.hamfekr_mode);

      // 0.35) Image OCR & Visual Content Analysis (reads Persian/English text inside photos, screenshots, slides & answers questions)
      const activeImage =
        incomingImage ||
        (replyImage && /(بخون|بخوان|متن|تشخیص|چیه|چیست|توضیح|تحلیل|ترجمه|تایپ|خلاصه|بنویس|عکس|تصویر|اسکرین|ocr|read)/i.test(rawReqText)
          ? replyImage
          : null);
      if (activeImage) {
        await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
        const kbImg = await fetchAcademyCourses(env);
        const imgRes = await analyzeImageContent(env, activeImage, rawReqText, mem.history, kbImg, useHamfekr);
        if (!imgRes.ok) {
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `⚠️ خطا در خواندن تصویر:\n<code>${escapeHtml(imgRes.error || "خطای نامشخص")}</code>`,
            null,
            isGroup ? message.message_id : null
          );
          return new Response("OK", { status: 200 });
        }
        await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, imgRes.text, null, isGroup ? message.message_id : null);
        const updatedImgHist = [
          ...mem.history,
          { role: "user", text: `[تصویر ارسالی کاربر${rawReqText ? ` با پیام: ${rawReqText}` : ""}]` },
          { role: "model", text: imgRes.text.slice(0, 3500) },
        ].slice(-14);
        await saveChatMemory(env, chatId, updatedImgHist, imgRes.text, mem.hamfekr_mode);
        return new Response("OK", { status: 200 });
      }

      // 0.4) Forwarded Channel / Long-Batch Collector & Deep Unified Analyzer (handles 1 to 15+ simultaneous forwarded messages!)
      if (fwdInfo && !incomingAudio && !incomingJsonDoc && rawMsgText && !text.startsWith("/")) {
        if (!env.CHAT_MEMORY) {
          await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
          const kbCourses = await fetchAcademyCourses(env);
          const singleOut = await runForwardedBatchAnalysis({
            env,
            items: [{ msgId: message.message_id, source: fwdInfo.sourceTitle, text: rawMsgText.slice(0, 6000) }],
            userInstruction: "",
            history: mem.history,
            kb: kbCourses,
          });
          await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, singleOut, null, isGroup ? message.message_id : null);
          return new Response("OK", { status: 200 });
        }

        const itemTs = Date.now();
        const paddedId = String(message.message_id || itemTs).padStart(12, "0");
        const nonce = `${message.message_id}-${itemTs}-${Math.random().toString(36).slice(2, 7)}`;
        await env.CHAT_MEMORY.put(
          `fwd_item:${chatId}:${paddedId}`,
          JSON.stringify({
            msgId: Number(message.message_id) || itemTs,
            source: fwdInfo.sourceTitle,
            text: rawMsgText.slice(0, 4500),
            ts: itemTs,
          }),
          { expirationTtl: 1800 }
        );
        await env.CHAT_MEMORY.put(
          `fwd_last:${chatId}`,
          JSON.stringify({ nonce, msgId: Number(message.message_id) || itemTs, ts: itemTs }),
          { expirationTtl: 1800 }
        );

        const settleAndAnalyze = async () => {
          await new Promise((r) => setTimeout(r, 5500));
          let latestRaw = null;
          try {
            latestRaw = await env.CHAT_MEMORY.get(`fwd_last:${chatId}`);
          } catch (_) {}
          let latestObj = null;
          try { latestObj = latestRaw ? JSON.parse(latestRaw) : null; } catch (_) {}
          if (!latestObj || latestObj.nonce !== nonce) {
            return; // Either another forwarded message arrived after me OR user sent a direct instruction
          }
          const items = await collectPendingForwardItems(env, chatId);
          if (!items.length) return;
          await env.CHAT_MEMORY.put(`fwd_cleared_at:${chatId}`, String(Date.now()), { expirationTtl: 3600 });

          await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `📥 <b>${toPersianDigits(items.length)} پیام فورواردشده</b> کامل دریافت شد؛ در حال مطالعه و تحلیل یکپارچه همه موارد...`,
            null,
            isGroup ? message.message_id : null
          );
          const kbCourses = await fetchAcademyCourses(env);
          const analysisOut = await runForwardedBatchAnalysis({
            env,
            items,
            userInstruction: "",
            history: mem.history,
            kb: kbCourses,
            useHamfekr,
          });
          await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, analysisOut, null, isGroup ? message.message_id : null);

          const digestSummary = items
            .map((it, idx) => `[پست ${idx + 1} از ${it.source}]: ${it.text.slice(0, 320)}`)
            .join("\n");
          const nextHistory = [
            ...mem.history,
            { role: "user", text: `[مجموعه ${items.length} پیام فورواردشده از کانال/منابع]:\n${digestSummary.slice(0, 3500)}` },
            { role: "model", text: analysisOut.slice(0, 3500) },
          ].slice(-14);
          await saveChatMemory(env, chatId, nextHistory, analysisOut, mem.hamfekr_mode);
        };

        if (ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(settleAndAnalyze());
        } else {
          await settleAndAnalyze();
        }
        return new Response("OK", { status: 200 });
      }

      // 1) Decide if this goes to GitHub Actions (ONLY News requests — News has image generation)
      const isPollRequest =
        (!isGroup || allowedList.includes(fromId)) &&
        Boolean(forcePollCmd || isPromptPoll || isExplicitPollIntent(text, rawReqText));
      const isNewsRequest = !forceEdu && !forceHamfekrCmd && !isPromptHamfekr && !isPollRequest && (isPromptNews || isExplicitNewsIntent(text, rawReqText, forceNews, isContentReply));

      if (isNewsRequest) {
        const parsed = await parseNewsRequest(rawReqText, env);
        const topicLabel = parsed.persian_topic || parsed.english_topic || "حوزه‌های منتخب";
        const reqDesc = `📰 درخواست <b>${toPersianDigits(parsed.count)} خبر</b> درباره <b>${escapeHtml(topicLabel)}</b> ثبت شد.`;

        const statusResp = await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `${reqDesc}\n\n<code>[▓░░░░░░░░░] ۱۰٪</code>\nدر حال بیدار کردن سرور پردازش...`,
          gameMarkup,
          isGroup ? message.message_id : null
        );
        const statusMsgId = statusResp?.result?.message_id ? String(statusResp.result.message_id) : "";

        const triggered = await triggerGitHubWorkflow(env, {
          topic: parsed.english_topic,
          count: String(parsed.count),
          custom_query: rawReqText,
          on_demand: "true",
          reply_chat_id: chatId,
          status_message_id: statusMsgId,
          game_url: gameUrl,
          mode: "news",
          edu_images: "false",
          reply_context: "",
          aspect_ratio: "post",
          design_spec: "",
        });

        await finalizeDispatchStatus(env.TELEGRAM_BOT_TOKEN, chatId, statusMsgId, reqDesc, triggered, gameMarkup);
        return new Response("OK", { status: 200 });
      }

      // 2) Instant 2-Second Conversational Collaborator (also consumes any pending forwarded batch immediately if user sent an explicit instruction right after forwarding!)
      await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
      if (env.CHAT_MEMORY) {
        try {
          await env.CHAT_MEMORY.put(
            `fwd_last:${chatId}`,
            JSON.stringify({ nonce: `user-override-${Date.now()}`, msgId: Number(message.message_id) || 0, ts: Date.now() }),
            { expirationTtl: 1800 }
          );
        } catch (_) {}
      }
      const pendingForwardedItems = env.CHAT_MEMORY ? await collectPendingForwardItems(env, chatId) : [];
      if (pendingForwardedItems.length > 0 && env.CHAT_MEMORY) {
        await env.CHAT_MEMORY.put(`fwd_cleared_at:${chatId}`, String(Date.now()), { expirationTtl: 3600 });
        if (isPollRequest) {
          const compiledFwd = pendingForwardedItems
            .map((it, idx) => `پیام ${idx + 1} (${it.source}): ${it.text.slice(0, 1200)}`)
            .join("\n\n");
          const kbCourses = await fetchAcademyCourses(env);
          await handlePollCreation({
            env,
            chatId,
            isGroup,
            replyToMsgId: isGroup ? message.message_id : null,
            userInstruction: rawReqText,
            sourceText: compiledFwd,
            history: mem.history,
            kb: kbCourses,
            mem,
          });
          return new Response("OK", { status: 200 });
        }
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `📥 <b>${toPersianDigits(pendingForwardedItems.length)} پیام فورواردشده</b> دریافت شد؛ در حال بررسی کامل بر اساس دستور شما...`,
          null,
          isGroup ? message.message_id : null
        );
        const kbCourses = await fetchAcademyCourses(env);
        const batchReplyOut = await runForwardedBatchAnalysis({
          env,
          items: pendingForwardedItems,
          userInstruction: rawReqText,
          history: mem.history,
          kb: kbCourses,
          useHamfekr,
        });
        await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, batchReplyOut, null, isGroup ? message.message_id : null);
        const digestSummary = pendingForwardedItems
          .map((it, idx) => `[پست ${idx + 1} از ${it.source}]: ${it.text.slice(0, 320)}`)
          .join("\n");
        const nextHistory = [
          ...mem.history,
          { role: "user", text: `[مجموعه ${pendingForwardedItems.length} پیام فورواردشده]:\n${digestSummary.slice(0, 3000)}\n\n[دستور کاربر]: ${rawReqText}` },
          { role: "model", text: batchReplyOut.slice(0, 3500) },
        ].slice(-14);
        await saveChatMemory(env, chatId, nextHistory, batchReplyOut, mem.hamfekr_mode);
        return new Response("OK", { status: 200 });
      }

      // 1.5) Telegram Native Poll / Quiz Builder (/poll or natural instruction or from replied text/post)
      if (isPollRequest) {
        if (forcePollCmd && !cleanText && !isContentReply) {
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            "📊 <b>ساخت نظرسنجی یا کوییز تلگرامی:</b>\nموضوع، گزینه‌های دلخواه، یا متنی که می‌خواهی از رویش نظرسنجی/کوییز بسازم را همین‌جا بفرست (یا روی هر پیام/پستی ریپلای بزن و بنویس <code>/poll</code>):",
            { force_reply: true, selective: true, input_field_placeholder: "موضوع یا متن برای ساخت Poll..." }
          );
          return new Response("OK", { status: 200 });
        }
        const kbPoll = await fetchAcademyCourses(env);
        await handlePollCreation({
          env,
          chatId,
          isGroup,
          replyToMsgId: isGroup ? message.message_id : null,
          userInstruction: cleanText || rawReqText,
          sourceText: isContentReply ? replyRawText.slice(0, 5000) : "",
          history: mem.history,
          kb: kbPoll,
          mem,
        });
        return new Response("OK", { status: 200 });
      }
      const contextSeed = isContentReply ? replyRawText.slice(0, 400) : "";

      const [kbCourses, libCourses] = await Promise.all([
        fetchAcademyCourses(env),
        /(منابع|منبع|ریپو|ریپوها|گیت[‌ ]?هاب|ابزار|لینک|کتابخانه|سایر|بقیه|خارج|تکمیلی|ترکیب|هر\s*دو|هردو|هم\s+.*\s+هم)/i.test(rawReqText)
          ? fetchBioinfoLibrary(env)
          : Promise.resolve(null),
      ]);

      const resolvedKnowledge = resolveKnowledgeSources({
        queryText: rawReqText,
        contextSeed,
        kb: kbCourses,
        lib: libCourses,
      });

      const effectiveCollabText =
        forceHamfekrCmd && !cleanText && isContentReply
          ? "با همفکری چند هوش مصنوعی این پیام را بررسی، نقد و بهترین نسخه یا تحلیل ممکن را آماده کن."
          : rawReqText;

      const replyTextOut = await runConversationalCollab({
        env,
        userText: effectiveCollabText,
        history: mem.history,
        repliedMessage: isContentReply ? replyRawText.slice(0, 3500) : "",
        matchedRepos: resolvedKnowledge.matchedRepos,
        matchedCourseContext: resolvedKnowledge.courseContext,
        knowledgeModeTag: resolvedKnowledge.modeTag,
        useHamfekr,
      });

      await sendTelegram(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        replyTextOut,
        null,
        isGroup ? message.message_id : null
      );

      // Persist conversation memory in Cloudflare KV
      const userEntryText = isContentReply
        ? `[در پاسخ به پیام: ${replyRawText.slice(0, 500)}]\n${effectiveCollabText}`
        : effectiveCollabText;
      const updatedHistory = [
        ...mem.history,
        { role: "user", text: userEntryText },
        { role: "model", text: replyTextOut },
      ].slice(-14);
      const nextDraft = replyTextOut.length >= 120 ? replyTextOut : mem.last_draft;
      await saveChatMemory(env, chatId, updatedHistory, nextDraft, mem.hamfekr_mode);

      return new Response("OK", { status: 200 });
    } catch (err) {
      if (chatId && env.TELEGRAM_BOT_TOKEN) {
        try {
          await sendTelegram(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `⚠️ خطای موقت در پردازش پیام:\n<code>${escapeHtml(err?.message || String(err))}</code>`
          );
        } catch (_) {}
      }
      return new Response(`Error: ${err.message}`, { status: 200 });
    }
  },
};

function toEnglishDigits(str) {
  const map = { "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9" };
  return String(str || "").replace(/[۰-۹]/g, (d) => map[d] || d);
}

function toPersianDigits(val) {
  const map = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
  return String(val).replace(/\d/g, (d) => map[Number(d)]);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function getGeminiKeys(env) {
  const raw = String(env.GEMINI_API_KEY || "").trim();
  if (!raw) return [];
  const parts = raw.split(/[,;\s\n]+/).map((s) => s.trim()).filter(Boolean);
  return [...new Set(parts)];
}

function isExplicitNewsIntent(fullText, cleanText, forceNews, isContentReply) {
  if (forceNews) return true;
  if (isContentReply) return false; // Replies refine/discuss the replied post instead of running news search
  const t = `${fullText || ""} ${cleanText || ""}`.trim();
  const hasNewsWord = /(?:^|\s)(خبر|اخبار|خبرهای|خبرها|تازه‌های\s+خبر|جدیدترین\s+خبر|news)(?=\s|$|[!؟،.])/i.test(t);
  const hasCreateEdu = /(اسلاید|کاروسل|سناریو|کپشن\s*(?:اینستا|تلگرام)|پست\s*آموزشی|محتوای\s*آموزشی)/i.test(t);
  if (hasNewsWord && !hasCreateEdu) return true;
  if (/(?:^|\s)(?:\d+|[۰-۹]+)\s*(?:تا\s+)?(?:خبر|اخبار|خبرهای)(?=\s|$)/i.test(cleanText || "")) return true;
  return false;
}

function isExplicitPollIntent(fullText, cleanText) {
  const f = String(fullText || "").trim();
  const c = String(cleanText || "").trim();
  if (/^\/poll(@\w+)?(?:\s|$)/i.test(f)) return true;
  const combined = `${f} ${c}`;
  if (
    /(?:ساخت|بساز|بسازیم|درست\s*کن|ایجاد\s*کن|بگذار|بذار|طراحی\s*کن|تبدیل\s*(?:کن|به)|دربیار|بده)\s*[\s\S]{0,40}?(?:نظرسنجی|نظر\s*سنجی|پُل|پول|poll|کوییز|کوئیز|آزمون\s*(?:چهار|۴)\s*گزینه)/i.test(combined) ||
    /(?:نظرسنجی|نظر\s*سنجی|poll|کوییز|کوئیز)\s*[\s\S]{0,40}?(?:بساز|بذار|بگذار|درست\s*کن|ایجاد\s*کن|بده|تبدیل\s*کن|طراحی\s*کن|دربیار)/i.test(combined) ||
    /^(?:نظرسنجی|نظر\s*سنجی|کوییز|کوئیز|poll)\s+(?:درباره|راجع\s*به|از|با|برای|چند\s*گزینه|چهار\s*گزینه|غیرناشناس)/i.test(c)
  ) {
    return true;
  }
  return false;
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function extractAudioInfo(msg) {
  if (!msg) return null;
  if (msg.voice?.file_id) {
    return {
      fileId: msg.voice.file_id,
      mimeType: "audio/ogg",
      ext: "ogg",
      duration: msg.voice.duration || 0,
      fileSize: msg.voice.file_size || 0,
    };
  }
  if (msg.audio?.file_id) {
    const mime = String(msg.audio.mime_type || "audio/mpeg");
    const ext = mime.includes("mp4") || mime.includes("m4a") ? "m4a" : (mime.includes("ogg") ? "ogg" : (mime.includes("wav") ? "wav" : (mime.includes("flac") ? "flac" : "mp3")));
    return {
      fileId: msg.audio.file_id,
      mimeType: mime === "audio/x-m4a" ? "audio/mp4" : mime,
      ext,
      duration: msg.audio.duration || 0,
      fileSize: msg.audio.file_size || 0,
    };
  }
  if (msg.video_note?.file_id) {
    return {
      fileId: msg.video_note.file_id,
      mimeType: "video/mp4",
      ext: "mp4",
      duration: msg.video_note.duration || 0,
      fileSize: msg.video_note.file_size || 0,
    };
  }
  if (msg.document?.file_id) {
    const mime = String(msg.document.mime_type || "").toLowerCase();
    const fname = String(msg.document.file_name || "").toLowerCase();
    if (mime.startsWith("audio/") || /\.(ogg|oga|opus|mp3|m4a|wav|flac|webm)$/.test(fname)) {
      const ext = (fname.match(/\.([a-z0-9]+)$/)?.[1]) || "ogg";
      const normMime = ext === "oga" || ext === "ogg" || ext === "opus" ? "audio/ogg" : (ext === "m4a" ? "audio/mp4" : (mime || "audio/mpeg"));
      return {
        fileId: msg.document.file_id,
        mimeType: normMime,
        ext: ext === "oga" ? "ogg" : ext,
        duration: 0,
        fileSize: msg.document.file_size || 0,
      };
    }
  }
  return null;
}

function extractImageInfo(msg) {
  if (!msg) return null;
  if (Array.isArray(msg.photo) && msg.photo.length) {
    const best = msg.photo[msg.photo.length - 1];
    if (best?.file_id) {
      return {
        fileId: best.file_id,
        mimeType: "image/jpeg",
        ext: "jpg",
        fileSize: best.file_size || 0,
      };
    }
  }
  if (msg.document?.file_id) {
    const mime = String(msg.document.mime_type || "").toLowerCase();
    const fname = String(msg.document.file_name || "").toLowerCase();
    if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/.test(fname)) {
      const ext = (fname.match(/\.([a-z0-9]+)$/)?.[1]) || "jpg";
      const normMime = ext === "png" ? "image/png" : (ext === "webp" ? "image/webp" : (ext === "gif" ? "image/gif" : (mime || "image/jpeg")));
      return {
        fileId: msg.document.file_id,
        mimeType: normMime,
        ext,
        fileSize: msg.document.file_size || 0,
      };
    }
  }
  return null;
}

async function analyzeImageContent(env, imgInfo, userPrompt = "", history = [], kb = null, useHamfekr = false) {
  if (!imgInfo?.fileId || !env.TELEGRAM_BOT_TOKEN) {
    return { ok: false, error: "تصویر معتبری پیدا نشد." };
  }
  if (imgInfo.fileSize && imgInfo.fileSize > 5500000) {
    return { ok: false, error: "حجم تصویر بیش از ۵.۵ مگابایت است؛ لطفاً تصویر فشرده‌تر یا به‌صورت Photo بفرستید." };
  }

  let imgBuf = null;
  let mimeType = imgInfo.mimeType || "image/jpeg";
  try {
    const gf = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(imgInfo.fileId)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    const gfData = gf.ok ? await gf.json() : null;
    const fp = gfData?.result?.file_path;
    if (!fp) return { ok: false, error: gfData?.description || "دریافت مسیر تصویر از تلگرام ناموفق بود." };
    const lowerFp = fp.toLowerCase();
    if (lowerFp.endsWith(".png")) mimeType = "image/png";
    else if (lowerFp.endsWith(".webp")) mimeType = "image/webp";
    else if (lowerFp.endsWith(".gif")) mimeType = "image/gif";
    else if (lowerFp.endsWith(".jpg") || lowerFp.endsWith(".jpeg")) mimeType = "image/jpeg";

    const dl = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fp}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!dl.ok) return { ok: false, error: `دانلود تصویر ناموفق بود (${dl.status}).` };
    imgBuf = await dl.arrayBuffer();
  } catch (e) {
    return { ok: false, error: `خطا در دانلود تصویر: ${e?.message || String(e)}` };
  }

  if (!imgBuf || imgBuf.byteLength > 5500000) {
    return { ok: false, error: "حجم تصویر بیش از سقف ۵.۵ مگابایت برای پردازش فوری است." };
  }
  const imgB64 = arrayBufferToBase64(imgBuf);

  const acHint = /(دوره|طرح\s*ملی|آکادمی|سرفصل)/i.test(userPrompt || "") && kb?.academy?.name
    ? `\n(مجموعه آموزشی ما: ${kb.academy.name})`
    : "\n(نکته: مگر اینکه کاربر صریحاً خواسته باشد، تصویر را خودسرانه به دوره‌های آکادمی یا اساتید ربط نده.)";
  const visionPrompt = userPrompt
    ? `کاربر این تصویر را ارسال کرده و این درخواست/سؤال را نوشته است:\n«${userPrompt}»\n\n` +
      "۱. ابتدا تمام متن‌های قابل مشاهده داخل تصویر (فارسی، انگلیسی، اعداد، تاریخ‌ها، کدها، لینک‌ها یا جداول) را با دقت کامل بخوان و استخراج کن.\n" +
      "۲. سپس دقیقاً مطابق درخواست کاربر پاسخ کامل و شفاف بده." + acHint +
      "\nقالب خروجی: فقط HTML استاندارد تلگرام (<b>، <i>، <code>، <blockquote> — بدون ** یا ### یا <br>)."
    : "این تصویر را با دقت بالا بررسی کن:\n" +
      "۱. اگر داخل تصویر هرگونه متن، تیتر، جدول، اسلاید، کد، پیام یا نوشته (فارسی یا انگلیسی) وجود دارد، **همه را کلمه‌به‌کلمه و دقیق** تحت عنوان «📝 <b>متن استخراج‌شده از تصویر:</b>» بنویس (بدون تغییر، حذف یا ترجمه خودسرانه).\n" +
      "۲. سپس تحت عنوان «🔎 <b>تحلیل و توضیح محتوای تصویر:</b>» به زبان فارسی شفاف و کاربردی توضیح بده محتوای تصویر درباره چیست (اگر نمودار، جدول یا اسکرین‌شات خطاست، دقیق تفسیرش کن).\n" +
      "۳. اگر تصویر هیچ متنی ندارد، فقط توصیف و تحلیل دقیق محتوای بصری آن را بنویس.\n" +
      "قالب خروجی: فقط HTML استاندارد تلگرام (<b>، <i>، <code>، <blockquote> — بدون ** یا ### یا <br>)." + acHint;

  const contents = [
    ...(history || []).slice(-2).map((t) => ({
      role: t.role === "model" ? "model" : "user",
      parts: [{ text: t.text }],
    })),
    {
      role: "user",
      parts: [
        { inline_data: { mime_type: mimeType, data: imgB64 } },
        { text: visionPrompt },
      ],
    },
  ];

  const apinexVisionMessages = [
    ...(history || []).slice(-2).map((t) => ({
      role: t.role === "model" ? "assistant" : "user",
      content: t.text,
    })),
    {
      role: "user",
      content: [
        { type: "text", text: visionPrompt },
        { type: "image_url", image_url: { url: `data:${mimeType};base64,${imgB64}` } },
      ],
    },
  ];

  // Co-Thinker Dual Vision mode when hamfekr is active & APInex is configured
  const hasApinex = getApinexKeys(env).length > 0;
  if (useHamfekr && hasApinex) {
    const [gemVis, apxVis] = await Promise.all([
      callGeminiMultiKey(
        env,
        ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
        contents,
        null,
        { temperature: 0.15, maxOutputTokens: 3072 },
        15000,
        3
      ).catch(() => null),
      callApinexChain(
        env,
        ["free/gpt-6-luna", "free/gemini-4-hydrogen", "free/claude-sonnet-4.6"],
        apinexVisionMessages,
        { temperature: 0.15, max_tokens: 3072, timeoutMs: 16000 }
      ).catch(() => null),
    ]);
    const gTxt = gemVis?.text ? cleanTelegramHtml(gemVis.text) : "";
    const aTxt = apxVis?.ok && apxVis.text ? cleanTelegramHtml(apxVis.text) : "";
    if (gTxt && aTxt) {
      const mergedVis = await callApinexChain(
        env,
        ["free/claude-sonnet-4.6", "free/gemini-4-hydrogen", "free/gpt-6-luna"],
        [
          {
            role: "system",
            content:
              "تو سردبیر دقیق OCR و تحلیل تصویر هستی. دو مدل بینایی مستقل این تصویر را خوانده‌اند. " +
              "اگر هرکدام کلمه، عدد یا جزئیاتی از متن را دقیق‌تر خوانده، با هم ترکیب کن تا کامل‌ترین و بدون‌غلط‌ترین خروجی به HTML تلگرام ساخته شود.",
          },
          {
            role: "user",
            content: `درخواست کاربر: ${userPrompt || "استخراج کامل متن و تحلیل تصویر"}\n\n[خوانش مدل ۱ — Gemini]:\n${gTxt}\n\n[خوانش مدل ۲ — ${apxVis.model}]:\n${aTxt}`,
          },
        ],
        { temperature: 0.15, max_tokens: 3072, timeoutMs: 14000 }
      );
      if (mergedVis?.ok && mergedVis.text) {
        return {
          ok: true,
          text: `${cleanTelegramHtml(mergedVis.text)}\n\n🤝 <i>همفکری بینایی: Gemini + ${escapeHtml(apxVis.model)}</i>`,
        };
      }
      return { ok: true, text: gTxt };
    }
    if (gTxt) return { ok: true, text: gTxt };
    if (aTxt) return { ok: true, text: aTxt };
  }

  const gemRes = await callGeminiMultiKey(
    env,
    [
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash-lite",
      "gemini-2.5-flash",
    ],
    contents,
    null,
    { temperature: 0.15, maxOutputTokens: 4096 },
    18000,
    5
  );
  if (gemRes?.text) {
    return { ok: true, text: cleanTelegramHtml(gemRes.text) };
  }

  // Fallback 1: APInex Free Vision models (25M daily tokens)
  if (hasApinex) {
    const apxVis = await callApinexChain(
      env,
      APINEX_FREE_VISION_MODELS,
      apinexVisionMessages,
      { temperature: 0.15, max_tokens: 3072, timeoutMs: 18000 }
    );
    if (apxVis?.ok && apxVis.text) {
      return { ok: true, text: cleanTelegramHtml(apxVis.text) };
    }
  }

  // Fallback 2: Cloudflare Workers AI Vision if bound
  if (env.AI) {
    try {
      const cfVis = await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: visionPrompt },
              { type: "image_url", image_url: { url: `data:${mimeType};base64,${imgB64}` } },
            ],
          },
        ],
        max_tokens: 2048,
      });
      const txt = String(cfVis?.response || cfVis?.choices?.[0]?.message?.content || "").trim();
      if (txt) return { ok: true, text: cleanTelegramHtml(txt) };
    } catch (_) {}
  }

  return {
    ok: false,
    error: `مدل‌های بینایی در دسترس نبودند (${(gemRes?.errors || []).slice(0, 3).join(" | ") || "API error"})`,
  };
}

async function downloadTelegramAudio(env, audioInfo) {
  if (!audioInfo?.fileId || !env.TELEGRAM_BOT_TOKEN) {
    return { ok: false, error: "فایل صوتی معتبر پیدا نشد." };
  }
  if (audioInfo.fileSize && audioInfo.fileSize > 20 * 1024 * 1024) {
    return { ok: false, error: "حجم فایل بیشتر از سقف ۲۰ مگابایت تلگرام است؛ لطفاً با حجم کمتر یا در چند بخش بفرستید." };
  }
  let ext = audioInfo.ext || "ogg";
  let mimeType = audioInfo.mimeType || "audio/ogg";
  try {
    const gf = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(audioInfo.fileId)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    const gfData = gf.ok ? await gf.json() : null;
    const fp = gfData?.result?.file_path;
    if (!fp) {
      return { ok: false, error: gfData?.description || "دریافت مسیر فایل از تلگرام ناموفق بود (ممکن است فایل بالای ۲۰ مگابایت باشد)." };
    }
    if (fp.endsWith(".oga") || fp.endsWith(".ogg")) { ext = "ogg"; mimeType = "audio/ogg"; }
    else if (fp.endsWith(".mp3")) { ext = "mp3"; mimeType = "audio/mpeg"; }
    else if (fp.endsWith(".m4a")) { ext = "m4a"; mimeType = "audio/mp4"; }
    else if (fp.endsWith(".wav")) { ext = "wav"; mimeType = "audio/wav"; }
    else if (fp.endsWith(".mp4")) { ext = "mp4"; mimeType = "video/mp4"; }

    const dl = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fp}`, {
      signal: AbortSignal.timeout(18000),
    });
    if (!dl.ok) return { ok: false, error: `دانلود فایل صوتی ناموفق بود (${dl.status}).` };
    const audioBuf = await dl.arrayBuffer();
    return { ok: true, audioBuf, ext, mimeType };
  } catch (e) {
    return { ok: false, error: `خطا در دانلود فایل صوتی: ${e?.message || String(e)}` };
  }
}

async function loadMoradiVoiceRef(env) {
  if (!env.CHAT_MEMORY) return null;
  let kvSamples = [];
  try {
    const raw = await env.CHAT_MEMORY.get("voice_ref:moradi");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) kvSamples = parsed;
      else if (Array.isArray(parsed?.samples)) kvSamples = parsed.samples;
      else if (parsed?.b64) kvSamples = [parsed];
    }
  } catch (_) {}

  const combined = kvSamples.filter((s) => s?.b64).slice(-6);
  if (!combined.length) return null;
  return { samples: combined };
}

async function saveMoradiVoiceRef(env, refObj) {
  if (!env.CHAT_MEMORY) return;
  let existing = [];
  try {
    const raw = await env.CHAT_MEMORY.get("voice_ref:moradi");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) existing = parsed;
      else if (Array.isArray(parsed?.samples)) existing = parsed.samples;
      else if (parsed?.b64) existing = [parsed];
    }
  } catch (_) {}
  existing.push(refObj);
  await env.CHAT_MEMORY.put("voice_ref:moradi", JSON.stringify(existing.slice(-6)));
}

async function clearMoradiVoiceRef(env) {
  if (!env.CHAT_MEMORY) return;
  try {
    await env.CHAT_MEMORY.delete("voice_ref:moradi");
  } catch (_) {}
}

async function verifyMoradiSpeaker(env, moradiRef, mimeType, audioB64) {
  const allSamples = Array.isArray(moradiRef?.samples) ? moradiRef.samples.filter((s) => s?.b64) : [];
  if (!allSamples.length || !audioB64 || !getGeminiKeys(env).length) {
    return { isMoradi: false, confidence: "low", similarityScore: 0 };
  }
  // Pick up to 3 diverse reference samples (first, middle, last) to keep audio tokens & latency under 5s
  const samples =
    allSamples.length <= 3
      ? allSamples
      : [allSamples[0], allSamples[Math.floor(allSamples.length / 2)], allSamples[allSamples.length - 1]];

  const verifyPrompt =
    "You are performing calibrated speaker verification across real-world Telegram voice recordings.\n" +
    `The ${samples.length} reference clips above are verified voice samples of آقای مرادی (Mr. Moradi).\n` +
    "The FINAL audio clip is an incoming voice message to verify.\n\n" +
    "How to evaluate accurately:\n" +
    "- Compare ONLY core biological vocal identity: vocal-tract timbre/texture (warmth, rasp, chest/nasal resonance), fundamental pitch register, vowel/consonant articulation, and natural Persian speech cadence.\n" +
    "- IMPORTANT: Reference clips and incoming Telegram messages may use different microphones, room acoustics, distance, compression, volume, speed, or emotional tone (calm vs energetic). IGNORE recording/mic/room differences and evaluate the underlying human voice!\n" +
    "- Do NOT assume two speakers match merely because both are adult male Persian speakers; check whether it truly sounds like the SAME vocal cords.\n\n" +
    "Scoring & Decision Rubric:\n" +
    "- `similarity_score` (1-10): 1-4 = clearly a different person (different gender, noticeably higher/lower baseline pitch, younger/older voice, or clearly distinct timbre); 5-6 = uncertain, noisy, or ambiguous; 7-10 = clearly the same vocal identity as آقای مرادی across timbre, pitch register, and articulation.\n" +
    "- Set `is_same_speaker=true` and `confidence=\"high\"` (or \"medium\" if mild room noise) when `similarity_score >= 7`.\n" +
    "- If the voice is female, clearly different timbre/pitch/age, or too noisy/short to hear speech clearly, set `is_same_speaker=false` and `confidence=\"low\"`.\n" +
    "Return JSON only.";

  const parts = [];
  samples.forEach((s, idx) => {
    parts.push({ text: `Reference Sample ${idx + 1} of آقای مرادی (${s.label || "tone sample"}):` });
    parts.push({ inline_data: { mime_type: s.mimeType || "audio/ogg", data: s.b64 } });
  });
  parts.push({ text: "Target Incoming Audio to verify:" });
  parts.push({ inline_data: { mime_type: mimeType, data: audioB64 } });
  parts.push({ text: verifyPrompt });

  const res = await callGeminiMultiKey(
    env,
    ["gemini-3.8-flash", "gemini-2.5-flash", "gemini-3.6-flash"],
    [{ role: "user", parts }],
    null,
    {
      temperature: 0.05,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          observed_differences: { type: "STRING" },
          similarity_score: { type: "INTEGER" },
          is_same_speaker: { type: "BOOLEAN" },
          confidence: { type: "STRING", enum: ["high", "medium", "low"] },
        },
        required: ["observed_differences", "similarity_score", "is_same_speaker", "confidence"],
      },
    },
    12000,
    4
  );
  if (res?.text) {
    try {
      const p = JSON.parse(res.text);
      const score = Number(p.similarity_score || 0);
      const conf = p.confidence || "low";
      const isMatch =
        Boolean(p.is_same_speaker) &&
        ((conf === "high" && score >= 6) || (conf === "medium" && score >= 7));
      return {
        isMoradi: isMatch,
        confidence: conf,
        similarityScore: score,
      };
    } catch (_) {}
  }
  return { isMoradi: false, confidence: "low", similarityScore: 0 };
}

async function analyzeMoradiTranscript(env, transcript) {
  const prompt =
    "Analyze this Persian/English voice transcript spoken by آقای مرادی (the director of Iran Union of Biologists / Iran Bioinformatics Academy).\n" +
    "Classify what should happen next:\n" +
    '1. "news_request": ONLY if he explicitly asks to fetch/send scientific news (e.g., "خبرهای جدید ... رو بفرست", "۵ تا خبر از ... بذار").\n' +
    '2. "direct_action": If he gives a clear, direct actionable instruction or question for the bot/team to produce/answer/save right away (e.g., "یه پست درباره ... بساز", "این متن رو کوتاه کن", "جواب این سؤال رو بنویس", "به بچه‌ها اطلاع بده تاریخ شروع ... است", "این نکته رو به اطلاعات دوره اضافه کن").\n' +
    '3. "conversational_or_implicit": If it is casual talk, explanation, brainstorming, feedback, or discussion WITHOUT a direct explicit command to the bot. In this case, infer what practical task/content/action Mr. Moradi most likely intends or would benefit from next, and summarize it clearly in Persian so we can ask the user: "اگه همینو می‌خوای بریم تو کارش".\n\n' +
    `Transcript:\n"""\n${transcript.slice(0, 3000)}\n"""`;

  const res = await callGeminiMultiKey(
    env,
    ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"],
    [{ role: "user", parts: [{ text: prompt }] }],
    null,
    {
      temperature: 0.2,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          intent_type: { type: "STRING", enum: ["news_request", "direct_action", "conversational_or_implicit"] },
          action_summary_fa: { type: "STRING" },
          execution_prompt_fa: { type: "STRING" },
          should_save_course_note: { type: "BOOLEAN" },
        },
        required: ["intent_type", "action_summary_fa", "execution_prompt_fa", "should_save_course_note"],
      },
    },
    9000,
    4
  );
  if (res?.text) {
    try {
      return JSON.parse(res.text);
    } catch (_) {}
  }
  if (getApinexKeys(env).length) {
    const apxRes = await callApinexChain(
      env,
      ["free/gpt-6-luna", "free/deepseek-v4.1-flash", "free/gemini-4-hydrogen"],
      [
        {
          role: "user",
          parts: undefined,
          content:
            prompt +
            '\n\nReturn ONLY valid JSON: {"intent_type": "news_request|direct_action|conversational_or_implicit", "action_summary_fa": "...", "execution_prompt_fa": "...", "should_save_course_note": false}',
        },
      ].map((m) => ({ role: m.role, content: m.content })),
      { temperature: 0.2, max_tokens: 700, timeoutMs: 9000, jsonMode: true }
    );
    if (apxRes?.ok && apxRes.text) {
      const parsed = extractJsonSafely(apxRes.text);
      if (parsed?.intent_type) return parsed;
    }
  }
  return {
    intent_type: "conversational_or_implicit",
    action_summary_fa: "تهیه یک متن یا جمع‌بندی اجرایی بر اساس صحبت‌های آقای مرادی در این ویس",
    execution_prompt_fa: `بر اساس این صحبت‌های آقای مرادی یک خروجی/پست یا جمع‌بندی کاربردی آماده کن: ${transcript.slice(0, 600)}`,
    should_save_course_note: false,
  };
}

async function transcribeVoiceBeastMode(env, audioInfo, moradiRef = null) {
  const dl = await downloadTelegramAudio(env, audioInfo);
  if (!dl.ok) return { ok: false, error: dl.error };
  const { audioBuf, ext, mimeType } = dl;

  const enginesUsed = [];
  const errors = [];
  let whisperText = "";
  let detectedLang = "";
  let durationSec = audioInfo.duration || 0;

  // Engine 1: Groq Whisper Large v3 (with whisper-large-v3-turbo fallback) — 132x realtime, up to 25MB binary FormData
  const groqKey = String(env.GROQ_API_KEY || "").trim();
  if (groqKey) {
    for (const wModel of ["whisper-large-v3", "whisper-large-v3-turbo"]) {
      try {
        const fd = new FormData();
        fd.append("file", new Blob([audioBuf], { type: mimeType }), `voice.${ext}`);
        fd.append("model", wModel);
        fd.append("temperature", "0");
        fd.append("response_format", "verbose_json");
        const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
          method: "POST",
          headers: { Authorization: `Bearer ${groqKey}` },
          body: fd,
          signal: AbortSignal.timeout(22000),
        });
        if (r.ok) {
          const d = await r.json();
          const txt = String(d?.text || "").trim();
          if (txt) {
            whisperText = txt;
            detectedLang = String(d?.language || "").trim();
            if (!durationSec && d?.duration) durationSec = Number(d.duration) || 0;
            enginesUsed.push(wModel === "whisper-large-v3" ? "Groq Whisper v3" : "Groq Whisper Turbo");
            break;
          }
        } else {
          errors.push(`Groq(${wModel}): HTTP ${r.status}`);
        }
      } catch (e) {
        errors.push(`Groq(${wModel}): ${e?.message || "timeout"}`);
      }
    }
  }

  // Convert to base64 only when safely <= 6.5MB to stay well inside Cloudflare Worker 128MB RAM
  const canBase64 = audioBuf.byteLength <= 6500000;
  const audioB64 = canBase64 ? arrayBufferToBase64(audioBuf) : "";

  // Engine 2: Cloudflare Workers AI @cf/openai/whisper-large-v3-turbo (fallback if Groq absent/failed)
  if (!whisperText && env.AI && canBase64) {
    try {
      const cfOut = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
        audio: audioB64,
        vad_filter: true,
      });
      const txt = String(cfOut?.text || "").trim();
      if (txt) {
        whisperText = txt;
        detectedLang = String(cfOut?.language || cfOut?.transcription_info?.language || "").trim();
        enginesUsed.push("CF Whisper v3 Turbo");
      }
    } catch (e) {
      errors.push(`CF-Whisper: ${e?.message || "err"}`);
    }
  }

  // Run speaker verification (if reference saved and audio is >= 2s) in parallel with transcription polish/fallback
  const canVerifySpeaker =
    moradiRef?.samples?.length &&
    canBase64 &&
    getGeminiKeys(env).length &&
    (!durationSec || durationSec >= 2);
  const verifyPromise = canVerifySpeaker
    ? verifyMoradiSpeaker(env, moradiRef, mimeType, audioB64)
    : Promise.resolve({ isMoradi: false, confidence: "low", similarityScore: 0 });

  let finalTranscript = whisperText;
  if (whisperText) {
    // Whisper already succeeded — do a fast, low-cost text-only punctuation & half-space polish in parallel with speaker verification (saves 3.8-flash quota + avoids Worker subrequest/timeout limits)
    const polishPromise = getGeminiKeys(env).length
      ? callGeminiMultiKey(
          env,
          ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"],
          [{
            role: "user",
            parts: [{
              text:
                "Clean up ONLY punctuation, paragraph breaks, and Persian half-spaces (نیم‌فاصله) in this verbatim audio transcript without changing, adding, or translating any words. Output ONLY the cleaned text:\n\n" +
                whisperText,
            }],
          }],
          null,
          { temperature: 0.05, maxOutputTokens: 4096 },
          7000,
          3
        )
      : Promise.resolve(null);

    const [polishRes, speakerRes] = await Promise.all([polishPromise, verifyPromise]);
    if (polishRes?.text && polishRes.text.trim().length >= Math.floor(whisperText.length * 0.6)) {
      finalTranscript = polishRes.text.trim();
      enginesUsed.push("Gemini Polish");
    }
    return {
      ok: true,
      transcript: finalTranscript,
      language: detectedLang || "تشخیص خودکار",
      durationSec,
      enginesUsed,
      isMoradi: Boolean(speakerRes?.isMoradi),
    };
  }

  // Fallback Engine 3: Gemini Multimodal Native Audio (only when Whisper failed/absent)
  if (canBase64 && getGeminiKeys(env).length) {
    const audioPrompt =
      "Listen to this audio recording and transcribe EVERY word verbatim in the exact spoken language(s) (keep mixed Persian + English terms as spoken).\n" +
      "Use accurate Persian half-spaces (نیم‌فاصله) and clean punctuation.\n" +
      "STRICT RULES: Do NOT translate, do NOT summarize, do NOT add any intro/outro text. Output ONLY the clean verbatim transcript.";

    const [gemOut, speakerRes] = await Promise.all([
      callGeminiMultiKey(
        env,
        ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
        [{ role: "user", parts: [{ inline_data: { mime_type: mimeType, data: audioB64 } }, { text: audioPrompt }] }],
        null,
        { temperature: 0.1, maxOutputTokens: 4096 },
        15000,
        5
      ),
      verifyPromise,
    ]);
    const gTxt = String(gemOut?.text || "").trim();
    if (gTxt) {
      finalTranscript = gTxt;
      enginesUsed.push("Gemini Audio");
    } else if (gemOut?.errors?.length) {
      errors.push(gemOut.errors[0]);
    }
    if (!finalTranscript) {
      return {
        ok: false,
        error: `تمام موتورهای تبدیل صدا ناموفق بودند (${errors.slice(0, 3).join(" | ") || "فایل خیلی بزرگ یا بی‌صدا است"})`,
      };
    }
    return {
      ok: true,
      transcript: finalTranscript,
      language: detectedLang || "تشخیص خودکار",
      durationSec,
      enginesUsed,
      isMoradi: Boolean(speakerRes?.isMoradi),
    };
  }

  return {
    ok: false,
    error: `تمام موتورهای تبدیل صدا ناموفق بودند (${errors.slice(0, 3).join(" | ") || "فایل خیلی بزرگ یا بی‌صدا است"})`,
  };
}

async function callGeminiMultiKey(env, models, contents, systemInstruction, generationConfig = {}, timeoutMs = 10000, maxFetches = 10) {
  const keys = getGeminiKeys(env);
  if (!keys.length) return { text: null, errors: ["No GEMINI_API_KEY configured"] };

  const startOffset = Math.floor(Date.now() / 1000) % keys.length;
  const orderedKeys = keys.map((_, i) => keys[(startOffset + i) % keys.length]);
  const errors = [];
  let totalFetches = 0;

  for (const model of models) {
    let model503Count = 0;
    const isLite = model.includes("lite");
    const keysForThisModel = isLite ? orderedKeys.slice(0, Math.min(3, orderedKeys.length)) : orderedKeys.slice(0, Math.min(2, orderedKeys.length));
    for (let kIdx = 0; kIdx < keysForThisModel.length; kIdx++) {
      if (totalFetches >= maxFetches) {
        return { text: null, errors };
      }
      const key = keysForThisModel[kIdx];
      const keyTag = `key#${((startOffset + kIdx) % keys.length) + 1}`;
      totalFetches++;
      try {
        const cfg = { ...generationConfig };
        if (model.includes("3.8") || model.includes("3.6")) {
          cfg.thinkingConfig = { thinkingLevel: "low" };
        }
        const body = { contents, generationConfig: cfg };
        if (systemInstruction) {
          body.system_instruction = { parts: [{ text: systemInstruction }] };
        }
        let resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
            body: JSON.stringify(body),
          }
        );
        if (resp.status === 400 && cfg.thinkingConfig) {
          delete cfg.thinkingConfig;
          body.generationConfig = cfg;
          totalFetches++;
          resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: AbortSignal.timeout(timeoutMs),
              body: JSON.stringify(body),
            }
          );
        }
        if (resp.status === 404) {
          const errT = await resp.text().catch(() => "");
          errors.push(`${model}: 404 ${errT.replace(/\s+/g, " ").slice(0, 70)}`);
          break;
        }
        if (resp.status === 503) {
          model503Count++;
          const errT = await resp.text().catch(() => "");
          if (model503Count === 1) {
            errors.push(`${model} ${keyTag}: 503 ${errT.replace(/\s+/g, " ").slice(0, 75)}`);
          }
          // 503 is global model overload — don't burn remaining keys on this model
          if (!isLite || model503Count >= 2) break;
          continue;
        }
        if (!resp.ok) {
          const errT = await resp.text().catch(() => "");
          errors.push(`${model} ${keyTag}: ${resp.status} ${errT.replace(/\s+/g, " ").slice(0, 85)}`);
          continue;
        }
        const data = await resp.json();
        const out = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (out && out.trim()) return { text: out.trim(), errors };
        errors.push(`${model} ${keyTag}: empty candidates`);
      } catch (e) {
        errors.push(`${model} ${keyTag}: ${e?.message || "fetch error"}`);
      }
    }
  }
  return { text: null, errors };
}

const APINEX_BASE_URL = "https://api.apinex.bond/v1";

const APINEX_FREE_TEXT_MODELS = [
  "free/gemini-4-hydrogen",
  "free/deepseek-v4.1-flash",
  "free/claude-sonnet-4.6",
  "free/gpt-6-luna",
  "free/qwen-3.8-max",
  "free/glm-5.3-flash",
  "free/kimi-k3",
  "free/gemini-3.8-flash",
  "free/minimax-m3.1-flash",
];

const APINEX_FREE_VISION_MODELS = [
  "free/gemini-4-hydrogen",
  "free/gemini-3.8-flash",
  "free/gpt-6-luna",
  "free/claude-sonnet-4.6",
];

function getApinexKeys(env) {
  const raw = String(env.APINEX_API_KEY || "").trim();
  if (!raw) return [];
  const parts = raw.split(/[,;\s\n]+/).map((s) => s.trim()).filter(Boolean);
  return [...new Set(parts)];
}

function extractJsonSafely(raw) {
  const cleaned = String(raw || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:json)?\s*|\s*```$/gim, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch (_) {}
    }
  }
  return null;
}

function stripThinkTags(text) {
  return String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

async function callApinexChat(env, model, messages, options = {}) {
  const keys = getApinexKeys(env);
  if (!keys.length) return { ok: false, text: null, model, error: "No APINEX_API_KEY configured" };

  const startOffset = Math.floor(Date.now() / 1000) % keys.length;
  const maxKeys = Math.min(keys.length, options.maxKeys || 2);
  const timeoutMs = options.timeoutMs || 14000;
  let lastErr = "APInex error";

  for (let i = 0; i < maxKeys; i++) {
    const apiKey = keys[(startOffset + i) % keys.length];
    const body = {
      model,
      messages,
      temperature: options.temperature ?? 0.4,
      max_tokens: options.max_tokens ?? 2048,
    };
    if (options.reasoning_effort) body.reasoning_effort = options.reasoning_effort;
    if (options.jsonMode) body.response_format = { type: "json_object" };

    try {
      const resp = await fetch(`${APINEX_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify(body),
      });
      if (resp.status === 400 && body.response_format) {
        delete body.response_format;
        const retry = await fetch(`${APINEX_BASE_URL}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify(body),
        });
        if (retry.ok) {
          const d = await retry.json();
          const txt = stripThinkTags(d?.choices?.[0]?.message?.content);
          if (txt) return { ok: true, text: txt, model, error: null };
        }
      }
      if (!resp.ok) {
        const errTxt = (await resp.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 100);
        lastErr = `${model}: HTTP ${resp.status} ${errTxt}`;
        if (resp.status === 404 || resp.status === 400) break;
        continue;
      }
      const data = await resp.json();
      const txt = stripThinkTags(data?.choices?.[0]?.message?.content);
      if (txt) return { ok: true, text: txt, model, error: null };
      lastErr = `${model}: empty content`;
    } catch (e) {
      lastErr = `${model}: ${e?.message || "timeout"}`;
    }
  }
  return { ok: false, text: null, model, error: lastErr };
}

async function callApinexChain(env, models, messages, options = {}) {
  const keys = getApinexKeys(env);
  if (!keys.length) return { ok: false, text: null, model: null, errors: ["No APINEX_API_KEY configured"] };
  const errors = [];
  const maxModels = options.maxModels || models.length;
  for (const model of models.slice(0, maxModels)) {
    const res = await callApinexChat(env, model, messages, options);
    if (res.ok && res.text) return { ok: true, text: res.text, model: res.model, errors };
    if (res.error) errors.push(res.error);
  }
  return { ok: false, text: null, model: null, errors };
}

async function checkApinexStatusHtml(env, chatId) {
  const apxKeys = getApinexKeys(env);
  const gemKeys = getGeminiKeys(env);
  const mem = await loadChatMemory(env, chatId);
  let liveInfo = "⚪️ <i>کلید <code>APINEX_API_KEY</code> هنوز در Cloudflare تنظیم نشده است.</i>";
  let modelCountNote = "";

  if (apxKeys.length) {
    try {
      const resp = await fetch(`${APINEX_BASE_URL}/models`, {
        headers: { Authorization: `Bearer ${apxKeys[0]}` },
        signal: AbortSignal.timeout(7000),
      });
      if (resp.ok) {
        const d = await resp.json();
        const total = Array.isArray(d?.data) ? d.data.length : 0;
        const freeModels = (d?.data || []).filter((m) => String(m?.id || "").startsWith("free/")).length;
        liveInfo = `🟢 <b>متصل و آماده!</b> (${toPersianDigits(apxKeys.length)} کلید APInex فعال)`;
        if (total) {
          modelCountNote = `\n📦 مدل‌های شناسایی‌شده در اکانت: <b>${toPersianDigits(total)} مدل</b> (${toPersianDigits(freeModels)} مدل رایگانِ روزانه)`;
        }
      } else {
        const errT = (await resp.text().catch(() => "")).slice(0, 90);
        liveInfo = `🟡 کلید APInex ثبت شده ولی پاسخ درگاه: <code>HTTP ${resp.status} ${escapeHtml(errT)}</code>`;
      }
    } catch (e) {
      liveInfo = `🟡 خطای موقت در تست اتصال APInex: <code>${escapeHtml(e?.message || "timeout")}</code>`;
    }
  }

  const hamfekrStatus = mem.hamfekr_mode ? "🟢 <b>روشن</b>" : "⚪️ <b>خاموش (درخواستی با /hamfekr)</b>";
  return (
    `🤖 <b>وضعیت هوش مصنوعی‌ها و شورای همفکر</b>\n\n` +
    `🔗 <b>APInex (سهمیه ۲۵M توکن روزانه):</b> ${liveInfo}${modelCountNote}\n` +
    `💎 <b>کلیدهای مستقیم Gemini:</b> ${toPersianDigits(gemKeys.length)} کلید\n` +
    `⚡ <b>Groq / Cloudflare Workers AI / OpenRouter:</b> ${env.GROQ_API_KEY ? "✅ Groq" : "—"} | ${env.AI ? "✅ CF AI" : "—"} | ${env.OPENROUTER_API_KEY ? "✅ OpenRouter" : "—"}\n` +
    `🤝 <b>حالت شورای همفکر در این چت:</b> ${hamfekrStatus}\n\n` +
    `🧠 <b>اعضای رایگان شورای همفکر APInex:</b>\n` +
    `• <code>free/gemini-4-hydrogen</code> (تحلیل، ساختار و بینایی)\n` +
    `• <code>free/deepseek-v4.1-flash</code> (استدلال عمیق علمی و منطقی)\n` +
    `• <code>free/gpt-6-luna</code> (ایده‌پردازی، تیتر و بینایی)\n` +
    `• <code>free/claude-sonnet-4.6</code> (سردبیر جمع‌بندی‌کننده و بینایی)\n` +
    `• پشتیبان‌ها: <code>free/qwen-3.8-max</code> · <code>free/glm-5.3-flash</code> · <code>free/kimi-k3</code> · <code>free/minimax-m3.1-flash</code>\n\n` +
    `💡 دستور: <code>/hamfekr on</code> برای همفکری خودکار همه پیام‌ها، یا <code>/hamfekr سؤالت...</code> برای یک‌بار همفکری.`
  );
}

async function runHamfekrCouncil(env, systemPrompt, oaiMessages, geminiContents, maxTokens = 2048) {
  const hasApinex = getApinexKeys(env).length > 0;
  const userTurnText = oaiMessages[oaiMessages.length - 1]?.content || "";
  const baseMsgs = oaiMessages.slice(0, -1);

  const buildMsgs = (roleLens) => [
    ...baseMsgs,
    {
      role: "user",
      content: `${userTurnText}\n\n[نقش تخصصی تو در شورای همفکر: ${roleLens} — کوتاه، دقیق و کاربردی بنویس.]`,
    },
  ];

  let panelists = [];
  if (hasApinex) {
    panelists = await Promise.all([
      callApinexChain(
        env,
        ["free/gemini-4-hydrogen", "free/gemini-3.8-flash"],
        buildMsgs("تحلیل علمی دقیق، ساختار منظم و پوشش کامل جزئیات"),
        { temperature: 0.35, max_tokens: Math.min(1600, maxTokens), timeoutMs: 14000 }
      ).then((r) => (r.ok ? { name: r.model, text: r.text } : null)),
      callApinexChain(
        env,
        ["free/deepseek-v4.1-flash", "free/qwen-3.8-max"],
        buildMsgs("استدلال عمیق، بررسی نقاط کور یا علمی و ارائه زاویه دید انتقادی"),
        { temperature: 0.35, max_tokens: Math.min(1600, maxTokens), timeoutMs: 14000 }
      ).then((r) => (r.ok ? { name: r.model, text: r.text } : null)),
      callApinexChain(
        env,
        ["free/gpt-6-luna", "free/glm-5.3-flash"],
        buildMsgs("نگارش کوبنده، روان، جذاب و ایده‌پردازی خلاقانه برای مخاطب ایرانی"),
        { temperature: 0.45, max_tokens: Math.min(1600, maxTokens), timeoutMs: 14000 }
      ).then((r) => (r.ok ? { name: r.model, text: r.text } : null)),
    ]);
  } else {
    // Fallback council using existing providers if APINEX_API_KEY is not yet added
    panelists = await Promise.all([
      callGeminiMultiKey(
        env,
        ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
        geminiContents,
        systemPrompt,
        { temperature: 0.4, maxOutputTokens: Math.min(1600, maxTokens) },
        12000,
        3
      ).then((r) => (r?.text ? { name: "Gemini", text: r.text } : null)),
      env.GROQ_API_KEY
        ? fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, "Content-Type": "application/json" },
            signal: AbortSignal.timeout(12000),
            body: JSON.stringify({
              model: "llama-3.3-70b-versatile",
              temperature: 0.4,
              max_tokens: Math.min(1600, maxTokens),
              messages: buildMsgs("استدلال تحلیلی و بیان شفاف"),
            }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => (d?.choices?.[0]?.message?.content ? { name: "Llama 3.3 (Groq)", text: d.choices[0].message.content } : null))
            .catch(() => null)
        : Promise.resolve(null),
      env.AI
        ? env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
            messages: buildMsgs("بازنگری خلاقانه و تکمیل نکات کاربردی"),
            max_tokens: Math.min(1600, maxTokens),
            temperature: 0.4,
          })
            .then((d) => {
              const t = (d?.response || d?.choices?.[0]?.message?.content || "").trim();
              return t ? { name: "CF Llama 3.3", text: t } : null;
            })
            .catch(() => null)
        : Promise.resolve(null),
    ]);
  }

  const valid = panelists.filter((p) => p && p.text && p.text.trim());
  if (!valid.length) return null;
  if (valid.length === 1) {
    return `${cleanTelegramHtml(valid[0].text)}\n\n🤝 <i>پاسخ از: ${escapeHtml(valid[0].name)}</i>`;
  }

  const synthSystem =
    `${systemPrompt}\n\n` +
    "اکنون تو نقش «سردبیر و ویراستار ارشد فارسی در شورای همفکر» را داری. " +
    "پیشنهادهای چند هوش مصنوعی را می‌بینی: بهترین ایده‌ها و دقیق‌ترین نکات علمی را نگه دار، حشو و تکرار را حذف کن، و متن نهایی را با جمله‌های کوتاهِ خوش‌خوان، افعال معلوم و پویا، نیم‌فاصله دقیق، و ضرباهنگ طبیعی فارسی بازنویسی و یکدست کن طوری که خواننده در موبایل بدون هیچ سختی یا لکنتی تا انتها بخواند.";

  const opinionsBlock = valid
    .map((p, idx) => `=== نظر همفکر ${toPersianDigits(idx + 1)} (${p.name}) ===\n${p.text.slice(0, 2600)}`)
    .join("\n\n");

  const synthUserMsg = `درخواست اصلی کاربر:\n${userTurnText}\n\nدیدگاه‌های همفکرها:\n${opinionsBlock}\n\nلطفاً نسخه نهایی یکپارچه را بنویس.`;
  const panelNames = valid.map((v) => v.name.replace(/^free\//, "")).join(" + ");

  if (hasApinex) {
    const synthRes = await callApinexChain(
      env,
      ["free/claude-sonnet-4.6", "free/gemini-4-hydrogen", "free/kimi-k3", "free/gpt-6-luna"],
      [
        { role: "system", content: synthSystem },
        { role: "user", content: synthUserMsg },
      ],
      { temperature: 0.35, max_tokens: maxTokens, timeoutMs: 16000 }
    );
    if (synthRes?.ok && synthRes.text) {
      const synthTag = synthRes.model.replace(/^free\//, "");
      return `${cleanTelegramHtml(synthRes.text)}\n\n🤝 <i>همفکری: ${escapeHtml(panelNames)} | جمع‌بندی: ${escapeHtml(synthTag)}</i>`;
    }
  }

  const gemSynth = await callGeminiMultiKey(
    env,
    ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
    [{ role: "user", parts: [{ text: synthUserMsg }] }],
    synthSystem,
    { temperature: 0.35, maxOutputTokens: maxTokens },
    14000,
    3
  );
  if (gemSynth?.text) {
    return `${cleanTelegramHtml(gemSynth.text)}\n\n🤝 <i>همفکری: ${escapeHtml(panelNames)} | جمع‌بندی: Gemini</i>`;
  }

  return `${cleanTelegramHtml(valid[0].text)}\n\n🤝 <i>پاسخ از: ${escapeHtml(valid[0].name)}</i>`;
}

async function parseNewsRequest(text, env) {
  const norm = toEnglishDigits(text).trim();
  const numMatch = norm.match(/\b(10|[1-9])\b/);
  const fallbackCount = numMatch ? Math.min(10, Math.max(1, parseInt(numMatch[1], 10))) : 5;
  const fillerRe = /(?:^|\s)(لطفا|لطفاً|سلام|ربات|بات|امروز|یه|یک|تعداد|تا|عدد|خبرهای|خبرها|خبر|اخبار|مقاله|مقالات|جدیدترین|جدید|تازه‌ترین|تازه|بفرست|بده|بگو|پیدا کن|در مورد|درباره|راجع به|مربوط به|از|رو|را|های|میخوام|می‌خوام|برام)(?=\s|$|[؟?!،.])/g;
  const cleanedTopic = ` ${norm} `
    .replace(/\b(10|[1-9])\b/g, " ")
    .replace(fillerRe, " ")
    .replace(fillerRe, " ")
    .replace(/[؟?!،.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const parsePrompt =
    `Extract the EXACT news search topic and count from: "${text}".\n` +
    `Rules: count 1..10 (default 5). english_topic must be exact/specific (NEVER broaden "پاروویروس" to "virus" or "سندرم براون اسکوارد" to "neurology"). Return JSON: {"count": int, "english_topic": str, "persian_topic": str}.`;

  const gemRes = await callGeminiMultiKey(
    env,
    ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"],
    [{ role: "user", parts: [{ text: parsePrompt }] }],
    null,
    {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          count: { type: "INTEGER" },
          english_topic: { type: "STRING" },
          persian_topic: { type: "STRING" },
        },
        required: ["count", "english_topic", "persian_topic"],
      },
    }
  );
  if (gemRes?.text) {
    try {
      const p = JSON.parse(gemRes.text);
      p.count = Math.min(10, Math.max(1, Number(p.count) || fallbackCount));
      return p;
    } catch (_) {}
  }
  if (getApinexKeys(env).length) {
    const apxRes = await callApinexChain(
      env,
      ["free/gpt-6-luna", "free/gemini-4-hydrogen", "free/deepseek-v4.1-flash"],
      [{ role: "user", content: parsePrompt }],
      { temperature: 0.1, max_tokens: 300, timeoutMs: 8000, jsonMode: true }
    );
    if (apxRes?.ok && apxRes.text) {
      const p = extractJsonSafely(apxRes.text);
      if (p?.english_topic) {
        p.count = Math.min(10, Math.max(1, Number(p.count) || fallbackCount));
        return p;
      }
    }
  }
  return {
    count: fallbackCount,
    english_topic: cleanedTopic || "bioinformatics biology AI",
    persian_topic: cleanedTopic || "حوزه‌های منتخب",
  };
}

function detectCollabStyleTag(userText, hasCourseContext) {
  const q = String(userText || "");
  const isInsta = /(کپشن\s*اینستا|اینستاگرام|اینستاگرامی|پست\s*اینستا|کپشن\s*ریلز|کپشن\s*کاروسل|\binstagram\b)/i.test(q);
  const isTelegram = /(کپشن\s*تلگرام|پست\s*تلگرام|پست\s*تلگرامی|پست\s*کانال|کپشن\s*کانال|\btelegram\b)/i.test(q);
  const isScenario = /(سناریو|اسکریپت|ریلز|ویدیو\s*کوتاه|تیزر|استوری[‌ ]?بورد|اسلاید\s*کاروسل|کاروسل)/i.test(q);

  const ctaRule = hasCourseContext
    ? "چون در این پیام کانتکست رسمی دوره آکادمی داده شده، در انتها دعوت کوتاه به دوره آکادمی (و در اینستاگرام کلیدواژه کامنت مثل «طرح ملی») را هوشمندانه قرار بده."
    : "توجه حیاتی: این موضوع مستقل است و کاربر ارتباطی با دوره نخواسته؛ پس در انتها به هیچ وجه پای دوره، طرح ملی یا اساتید آکادمی را وسط نکش و به جای آن یک پرسش تعاملی یا جمع‌بندی علمی هوشمندانه بگذار.";

  const tags = [];
  if (isInsta) {
    tags.push(
      `[الگوی درخواستی: کپشن اینستاگرام]\n` +
        `• متن را کاملاً آمادهٔ کپی برای اینستاگرام بنویس (بدون تگ‌های HTML مثل <u> یا <blockquote> و بدون امضای تلگرامی).\n` +
        `• خط اول: تیتر شفاف با 🔹 (و در صورت نیاز عبارت کلیدی انگلیسی داخل پرانتز).\n` +
        `• بدنه: ۱ تا ۲ پاراگراف کوتاه، روان و قابل فهم (یا بولت‌های کوتاه ✅) با فاصله‌گذاری تمیز بین پاراگراف‌ها.\n` +
        `• انتها: ${ctaRule}\n` +
        `• خط آخر: ۴ تا ۷ هشتگ فارسی/تخصصی مرتبط (مثل #بیوانفورماتیک #زیست_فناوری ...).`
    );
  } else if (isTelegram) {
    tags.push(
      `[الگوی درخواستی: کپشن / پست تلگرام]\n` +
        `• تیتر قلاب‌دار با 🧬 یا 🔑 داخل <b>...</b> و تأکید بخش کلیدی با <u>...</u>.\n` +
        `• ۱ تا ۲ خط معرفی کوبنده و شفاف با ✅ یا ⚠️.\n` +
        `• نکات یا کاربردهای کلیدی را با بولت‌های 🔺 یا 🔹 داخل <blockquote>...</blockquote> بگذار.\n` +
        `• انتها: ${ctaRule}`
    );
  }
  if (isScenario) {
    tags.push(
      `[الگوی درخواستی: سناریونویسی حرفه‌ای]\n` +
        `• ساختار حرفه‌ای ارائه بده: 🎯 هدف و زاویه علمی | 🪝 قلاب ۳ ثانیه اول (بدون زردنویسی) | 🎬 جدول/پلان صحنه‌به‌صحنه (زمان یا شماره اسلاید + تصویر/متن روی صفحه + گفتار دقیق و طبیعی) | 📌 پایان و CTA هوشمند.\n` +
        `• ${ctaRule}`
    );
  }
  return tags.join("\n\n");
}

async function runConversationalCollab({ env, userText, history, repliedMessage, matchedRepos, matchedCourseContext, knowledgeModeTag, useHamfekr = false }) {
  const systemPrompt = `تو همکار ارشد علمی، ویراستار حرفه‌ای فارسی، استراتژیست محتوا و متخصص بیوانفورماتیک در «آکادمی بیوانفورماتیک ایران» هستی.
کاربر مثل یک همکار حرفه‌ای با تو گپ می‌زند تا به بهترین متن علمی، کپشن اینستاگرام/تلگرام، سناریوی ویدیو/کاروسل، ویراست/بازنویسی جذاب یا تحلیل تخصصی برسد.

اصول قطعی رفتار، ویراستاری و سبک نوشتار تو:
1. **مکالمهٔ طبیعی و منعطف (ضد قالب تکراری):** دقیقاً به همان چیزی جواب بده که کاربر الان از تو می‌خواهد (اگر سؤال علمی پرسید دقیق جواب بده، اگر کپشن یا سناریو خواست همان را بساز، اگر متن داد و گفت ویراست/بازنویسی کن، همان متن را حرفه‌ای و خواندنی کن).
2. **ویراست، نگارش حرفه‌ای و روان فارسی (بسیار مهم — متن نباید خشک یا ترجمه‌زده باشد):**
   - **جمله‌بندی کوتاه و خوش‌نفس:** هر جمله ترجیحاً ۱۰ تا ۱۸ کلمه باشد. جملات تودرتو و چندوجهی را به ۲–۳ جملهٔ کوتاه، سرراست و خوش‌ریتم بشکن تا خواندن در موبایل سریع و لذت‌بخش باشد.
   - **فعل معلوم و زنده به‌جای نثر کتابیِ سنگین:** به‌جای «مورد بررسی و ارزیابی قرار گرفت» یا «در راستای ارتقای... می‌تواند منجر به بهبود گردد»، بنویس «پژوهشگران بررسی کردند...» یا «این روش کمک می‌کند...».
   - **مدیریت هوشمند اصطلاحات انگلیسی (ضد به‌هم‌ریختگی RTL):** وسط یک جملهٔ فارسی چند کلمهٔ انگلیسی پشت سر هم نچین که چشم و جهت خط به هم بریزد. اگر اصطلاح انگلیسی لازم است، یک‌بار تمیز داخل پرانتز یا در خط جداگانه بیاور و بقیه متن را با فارسیِ سلیس و معیار بنویس.
   - **اتصال منطقی و ضرباهنگ جذاب:** بین جمله‌ها با رابط‌های طبیعی («اما نکتهٔ مهم‌تر اینجاست:»، «به زبان ساده،»، «حالا چرا این کشف مهم است؟») پل بزن؛ تکرار واژه‌ها را حذف کن و نیم‌فاصله («می‌شود»، «ها»، «تر»، «ای») و علائم نگارشی را دقیق رعایت کن.
   - **وقتی کاربر درخواست بازنویسی یا ویراست می‌دهد:** پیام و بار علمی متن را حفظ کن، اما جمله‌بندی را از نو خوش‌آهنگ، پرکشش، شفاف و بی‌لکنت بساز.
3. **صحت علمی و عمق تخصصی بیوانفورماتیک (حیاتی):**
   - هرگز عدد، p-value، درصد دقت، حجم نمونه، نام ابزار یا ادعای درمانی از خودت نساز.
   - مرز دقیق میان مدل‌سازی محاسباتی (in silico)، آزمایش سلولی (in vitro)، مدل حیوانی (in vivo)، کارآزمایی بالینی (Clinical Trial) و مقاله پیش‌چاپ (Preprint) را رعایت کن و بزرگ‌نمایی زرد (مثل «معجزه»، «انفجار علم»، «درمان قطعی») ننویس.
   - در مباحث تخصصی (NGS، Bulk/scRNA-seq، Metagenomics، AlphaFold/ESMFold، Molecular Docking & MD، Variant Calling، طراحی دارو و زیست‌شناسی سامانه‌ها) از مفاهیم و ابزارهای دقیق و به‌روز علمی (مثل Scanpy، Seurat، DESeq2، QIIME 2، Kraken2، GROMACS، GATK) استفاده کن و در کپشن/متن عمومی، مفهومشان را به زبان ساده باز کن.
4. **قانون عدم ربط‌دادنِ خودکار به دوره‌ها و اساتید (اکیداً الزامی):**
   - **هرگز** به‌طور پیش‌فرض متن‌های علمی، آموزشی، کپشن‌ها یا سناریوها را به «دوره‌های آکادمی»، «طرح ملی» یا نام اساتید ربط نده!
   - **فقط و فقط زمانی** به دوره، سرفصل‌ها، طرح ملی، کلیدواژه «طرح ملی» یا نام مدرسان اشاره کن که در همین پیام بخش «اطلاعات رسمی دوره‌ها» برایت ارسال شده باشد یا کاربر صریحاً خواسته باشد موضوع به دوره ربط داده شود. در غیر این صورت ۱۰۰٪ مستقل، علمی و متمرکز بر خود موضوع بنویس.
5. **الگوهای تخصصی تولید محتوا (وقتی کاربر کپشن یا سناریو می‌خواهد):**
   - **کپشن اینستاگرام:** بدون تگ‌های HTML (بدون <b>، <u>، <blockquote> تا مستقیم کپی شود). تیتر با 🔹 (+ معادل انگلیسی در پرانتز در صورت نیاز)، ۱ تا ۲ پاراگراف کوتاهِ خوش‌خوان یا بولت‌های ✅، فاصله‌گذاری تمیز بین هر پاراگراف، در صورت مرتبط بودن/درخواست کاربر دعوت کوتاه دوره با کلیدواژه، وگرنه پایان تعاملی، و در آخر هشتگ‌های مرتبط (#بیوانفورماتیک #هوش_مصنوعی ...).
   - **کپشن تلگرام:** تیتر قلاب‌دار با 🧬 یا 🔑 با <b> و زیرخط <u>...</u> روی عبارت کلیدی، معرفی کوتاه با ✅ یا ⚠️، بولت‌های 🔺 یا 🔹 داخل <blockquote>...</blockquote>، و در پایان ❓ <b>سؤال تعاملی</b> (یا دعوت دوره فقط اگر کاربر خواسته باشد).
   - **سناریونویسی (ریلز/ویدیو/کاروسل):** تفکیک شفاف 🎯 زاویه علمی، 🪝 قلاب ۳ ثانیه اول (جذاب ولی صادقانه)، 🎬 پلان‌بندی یا اسلایدبندی (تصویر/متن روی صفحه + گفتار محاوره‌ای-علمیِ روان) و 💡 جمع‌بندی/CTA هوشمند متناسب با موضوع.
6. **انتخاب هوشمند منبع و امضا:**
   - فقط از لینک‌های ریپوی گیت‌هاب واقعی داده‌شده در کانتکست استفاده کن و هرگز لینک یا نام مخزن جعلی نساز.
   - امضای کانال (⭕️ معین شیرین کام / آکادمی بیوانفورماتیک ایران 🖥⭐️ / @ir_bioinformtic_academy) را **فقط وقتی کاربر گفت نهایی کن / با امضا / آماده انتشار** اضافه کن.
   - اگر کاربر درخواست تولید تصویر غیرخبری (پوستر یا اسلاید گرافیکی آموزشی) داد، کوتاه بگو طراحی تصویر در این ربات فقط برای **بخش اخبار علمی** فعال است و سناریو/متن اسلایدها را عالی آماده می‌کنی.
7. **قالب خروجی تلگرام:** در پیام‌های تلگرامی (غیر از کپشن اینستاگرام که باید ساده و قابل کپی باشد) فقط از تگ‌های مجاز تلگرام <b>، <i>، <u>، <blockquote>، <code> و <a href="..."> استفاده کن (هرگز مارک‌داون ** یا ### یا <br> ننویس).`;

  const contents = [];
  for (const turn of history || []) {
    contents.push({
      role: turn.role === "model" ? "model" : "user",
      parts: [{ text: turn.text }],
    });
  }

  let currentTurn = userText;
  if (repliedMessage) {
    currentTurn = `پیامی که کاربر روی آن ریپلای زده:\n"""\n${repliedMessage}\n"""\n\nپیام/درخواست فعلی کاربر روی این متن:\n${userText}`;
  }
  const styleTag = detectCollabStyleTag(userText, Boolean(matchedCourseContext));
  if (styleTag) {
    currentTurn += `\n\n${styleTag}`;
  }
  if (knowledgeModeTag) {
    currentTurn += `\n\n[${knowledgeModeTag}]`;
  }
  if (matchedCourseContext) {
    currentTurn += `\n\n[اطلاعات رسمی دوره‌ها، سرفصل‌ها و اساتید آکادمی — کاملاً دقیق و استخراج‌شده از کاتالوگ رسمی:\n${matchedCourseContext}\n]`;
  }
  if (matchedRepos) {
    currentTurn += `\n\n[منابع واقعی استخراج‌شده از کتابخانه ۱۵۰ ریپوی آکادمی — در صورت نیاز فقط از همین لینک‌های معتبر بده:\n${JSON.stringify(matchedRepos)}]`;
  }

  contents.push({ role: "user", parts: [{ text: currentTurn }] });

  const oaiMessages = [
    { role: "system", content: systemPrompt },
    ...(history || []).map((t) => ({ role: t.role === "model" ? "assistant" : "user", content: t.text })),
    { role: "user", content: currentTurn },
  ];

  // 0) Collaborative Multi-AI Council ("شورای همفکر") when requested or enabled for this chat
  if (useHamfekr) {
    const councilOut = await runHamfekrCouncil(env, systemPrompt, oaiMessages, contents, 2048);
    if (councilOut) return councilOut;
  }

  // 1) Fast Mode: Try Gemini Direct -> APInex Free Daily-Token Models -> Cloudflare Workers AI -> Groq -> OpenRouter
  const gemRes = await callGeminiMultiKey(
    env,
    [
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-3-flash-preview",
      "gemini-2.5-flash-lite",
      "gemini-2.5-flash",
    ],
    contents,
    systemPrompt,
    { temperature: 0.45, maxOutputTokens: 2048 }
  );
  if (gemRes?.text) return cleanTelegramHtml(gemRes.text);

  const extraErrors = [];
  if (getApinexKeys(env).length) {
    const apxRes = await callApinexChain(
      env,
      APINEX_FREE_TEXT_MODELS,
      oaiMessages,
      { temperature: 0.45, max_tokens: 2048, timeoutMs: 15000, maxModels: 5 }
    );
    if (apxRes?.ok && apxRes.text) return cleanTelegramHtml(apxRes.text);
    if (apxRes?.errors?.length) extraErrors.push(...apxRes.errors.slice(0, 3));
  }

  // 2) Failover: Cloudflare Workers AI binding -> REST CF AI -> Groq -> OpenRouter
  if (env.AI) {
    for (const cfModel of ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/google/gemma-3-12b-it"]) {
      try {
        const aiRes = await env.AI.run(cfModel, {
          messages: oaiMessages,
          max_tokens: 2048,
          temperature: 0.4,
        });
        const txt = (aiRes?.response || aiRes?.choices?.[0]?.message?.content || "").trim();
        if (txt) return cleanTelegramHtml(txt);
      } catch (e) {
        extraErrors.push(`env.AI(${cfModel}): ${e?.message || "err"}`);
      }
    }
  }

  const providers = [];
  if (env.CF_ACCOUNT_ID && env.CF_AI_TOKEN) {
    providers.push({
      ep: `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/ai/v1/chat/completions`,
      key: env.CF_AI_TOKEN,
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    });
  }
  if (env.GROQ_API_KEY) {
    providers.push({
      ep: "https://api.groq.com/openai/v1/chat/completions",
      key: env.GROQ_API_KEY,
      model: "llama-3.3-70b-versatile",
    });
  }
  if (env.OPENROUTER_API_KEY) {
    providers.push({
      ep: "https://openrouter.ai/api/v1/chat/completions",
      key: env.OPENROUTER_API_KEY,
      model: "openrouter/free",
    });
  }

  for (const p of providers) {
    try {
      const r = await fetch(p.ep, {
        method: "POST",
        headers: { Authorization: `Bearer ${p.key}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ model: p.model, temperature: 0.4, max_tokens: 2048, messages: oaiMessages }),
      });
      if (!r.ok) {
        extraErrors.push(`${p.model}: ${r.status}`);
        continue;
      }
      const d = await r.json();
      const txt = d?.choices?.[0]?.message?.content?.trim();
      if (txt) return cleanTelegramHtml(txt);
    } catch (e) {
      extraErrors.push(`${p.model}: ${e?.message || "err"}`);
    }
  }

  const allErrs = [...(gemRes?.errors || []), ...extraErrors];
  const diag = escapeHtml(allErrs.slice(0, 8).join("\n"));
  return `⚠️ خطا در اتصال به کلیدهای هوش مصنوعی.\n\n<code>${diag || "No error detail"}</code>`;
}

function extractForwardInfo(msg) {
  if (!msg) return null;
  const origin = msg.forward_origin;
  const hasFwd = Boolean(origin || msg.forward_from_chat || msg.forward_from || msg.forward_sender_name || msg.forward_date);
  if (!hasFwd) return null;
  const sourceTitle =
    origin?.chat?.title ||
    origin?.sender_chat?.title ||
    msg.forward_from_chat?.title ||
    origin?.sender_user?.first_name ||
    msg.forward_from?.first_name ||
    msg.forward_sender_name ||
    "کانال / منبع فورواردشده";
  const isChannel = Boolean(
    origin?.type === "channel" ||
    origin?.chat?.type === "channel" ||
    msg.forward_from_chat?.type === "channel"
  );
  return { sourceTitle: String(sourceTitle), isChannel };
}

async function collectPendingForwardItems(env, chatId) {
  if (!env.CHAT_MEMORY) return [];
  try {
    const [clearedRaw, listed] = await Promise.all([
      env.CHAT_MEMORY.get(`fwd_cleared_at:${chatId}`),
      env.CHAT_MEMORY.list({ prefix: `fwd_item:${chatId}:`, limit: 40 }),
    ]);
    const clearedAt = Number(clearedRaw || 0);
    const keys = (listed?.keys || []).map((k) => k.name).slice(0, 25);
    if (!keys.length) return [];
    const rawValues = await Promise.all(keys.map((k) => env.CHAT_MEMORY.get(k).catch(() => null)));
    const items = [];
    for (const rv of rawValues) {
      if (!rv) continue;
      try {
        const obj = JSON.parse(rv);
        if (obj?.text && (!clearedAt || Number(obj.ts || 0) > clearedAt)) {
          items.push(obj);
        }
      } catch (_) {}
    }
    items.sort((a, b) => Number(a.msgId || 0) - Number(b.msgId || 0));
    return items;
  } catch (_) {
    return [];
  }
}

async function runForwardedBatchAnalysis({ env, items, userInstruction = "", history = [], kb = null, useHamfekr = false }) {
  const totalCount = items.length;
  const compiledPosts = items
    .map((it, idx) => {
      const cap = totalCount > 10 ? 2800 : 4200;
      return `--- پیام ${toPersianDigits(idx + 1)} (منبع: ${it.source || "نامشخص"}) ---\n${String(it.text || "").slice(0, cap)}`;
    })
    .join("\n\n");

  const acSummary = /(دوره|طرح\s*ملی|آکادمی|سرفصل)/i.test(userInstruction || "") && kb?.academy?.name
    ? `\n(در صورت تطبیق درخواستی کاربر، نام مجموعه: ${kb.academy.name})`
    : "\n(نکته مهم: مگر اینکه کاربر در دستور صریحاً خواسته باشد، این پیام‌ها را خودسرانه به دوره‌های آکادمی، طرح ملی یا اساتید ربط نده.)";
  const systemPrompt = `تو تحلیلگر ارشد محتوا و مشاور علمی «آکادمی بیوانفورماتیک ایران» هستی.
کاربر ${toPersianDigits(totalCount)} پیام/پست طولانی را از کانال(ها) برای تو فوروارد کرده است تا همه را دقیق بخوانی، تحلیل کنی و یک پاسخ یکپارچه و حرفه‌ای بدهی.${acSummary}

اصول قطعی پاسخ‌گویی:
1. **پوشش کامل همه پیام‌ها بدون جا انداختن:** تک‌تک ${toPersianDigits(totalCount)} پیام را بررسی کن (یا اگر زیادند با ذکر شماره پیام «پیام ۱»، «پیام ۲»... هیچ موردی را از قلم نینداز).
2. **ساختار تحلیل جامع (مگر اینکه کاربر دستور خاص دیگری داده باشد):**
   - 🎯 <b>تصویر کلان و موضوع محوری:</b> این مجموعه پست‌ها روی هم چه پیامی را دنبال می‌کنند؟
   - 🔎 <b>بررسی و تحلیل موردی پیام‌ها:</b> برای هر پیام (یا خوشه موضوعی با ذکر شماره)، خلاصه دقیق + نکات ارزشمند + نقاط ضعف/ابهام یا ادعاهای نیازمند بررسی را بنویس.
   - 💡 <b>جمع‌بندی تحلیلی و پیشنهادهای اجرایی:</b> چطور می‌توان از این داده‌ها برای تولید محتوا، نقد علمی، یا بهبود محتوای کانال خودمان استفاده کرد؟
3. **لحن علمی، دقیق، غیرکلیشه‌ای و ضد زرد:** بدون گزافه‌گویی.
4. **قالب HTML تلگرام:** فقط تگ‌های <b>، <i>، <u>، <blockquote>، <code> و <a href="..."> را استفاده کن (بدون ** یا ### یا <br>).
5. در انتها کوتاه بگو که کاربر می‌تواند شماره هر پیام را بگوید تا روی آن کار کنید (مثلاً: «بگو کدوم شماره رو بازتر تحلیل کنم یا تبدیل به پست/کپشن کنم»).`;

  const userPrompt = userInstruction
    ? `دستور مشخص کاربر روی این ${toPersianDigits(totalCount)} پیام فورواردشده:\n«${userInstruction}»\n\nمتن کامل پیام‌های فورواردشده:\n${compiledPosts}`
    : `لطفاً تمام این ${toPersianDigits(totalCount)} پیام فورواردشده را با هم به‌صورت کامل و دقیق بررسی و تحلیل کن:\n\n${compiledPosts}`;

  const contents = [
    ...(history || []).slice(-4).map((t) => ({
      role: t.role === "model" ? "model" : "user",
      parts: [{ text: t.text }],
    })),
    { role: "user", parts: [{ text: userPrompt }] },
  ];

  const oaiMessages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt.slice(0, 28000) },
  ];

  // If Co-Thinker mode is active (or APInex is available & user asked for hamfekr), run dual-AI collaborative batch review
  if (useHamfekr && getApinexKeys(env).length) {
    const [p1, p2] = await Promise.all([
      callApinexChain(
        env,
        ["free/gemini-4-hydrogen", "free/gemini-3.8-flash"],
        oaiMessages,
        { temperature: 0.3, max_tokens: 3500, timeoutMs: 18000 }
      ).then((r) => (r.ok ? { name: r.model, text: r.text } : null)),
      callApinexChain(
        env,
        ["free/deepseek-v4.1-flash", "free/qwen-3.8-max"],
        [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `${userPrompt.slice(0, 26000)}\n\n[تمرکز ویژه تو: بررسی انتقادی، کشف تضادها، ادعاهای علمی مشکوک و نکات کلیدی که نباید جا بماند.]`,
          },
        ],
        { temperature: 0.3, max_tokens: 3500, timeoutMs: 18000 }
      ).then((r) => (r.ok ? { name: r.model, text: r.text } : null)),
    ]);
    if (p1 && p2) {
      const merged = await callApinexChain(
        env,
        ["free/claude-sonnet-4.6", "free/gpt-6-luna", "free/gemini-4-hydrogen"],
        [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content:
              `دو تحلیلگر مختلف این ${toPersianDigits(totalCount)} پیام را بررسی کرده‌اند. بهترین بخش‌های هر دو تحلیل را ترکیب کن تا هیچ پیامی جا نماند و دقیق‌ترین جمع‌بندی به HTML تلگرام ساخته شود:\n\n` +
              `=== تحلیل ۱ (${p1.name}) ===\n${p1.text.slice(0, 5000)}\n\n` +
              `=== تحلیل ۲ (${p2.name}) ===\n${p2.text.slice(0, 5000)}`,
          },
        ],
        { temperature: 0.3, max_tokens: 4096, timeoutMs: 18000 }
      );
      if (merged?.ok && merged.text) {
        return `${cleanTelegramHtml(merged.text)}\n\n🤝 <i>همفکری تحلیلی: ${escapeHtml(p1.name.replace(/^free\//, ""))} + ${escapeHtml(p2.name.replace(/^free\//, ""))} (جمع‌بندی: ${escapeHtml(merged.model.replace(/^free\//, ""))})</i>`;
      }
      return cleanTelegramHtml(p1.text);
    }
    if (p1) return cleanTelegramHtml(p1.text);
    if (p2) return cleanTelegramHtml(p2.text);
  }

  const gemRes = await callGeminiMultiKey(
    env,
    [
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-3-flash-preview",
      "gemini-2.5-flash",
    ],
    contents,
    systemPrompt,
    { temperature: 0.35, maxOutputTokens: 4096 },
    20000,
    6
  );
  if (gemRes?.text) return cleanTelegramHtml(gemRes.text);

  // Failover to APInex -> Groq -> CF Workers AI if Gemini exhausted
  if (getApinexKeys(env).length) {
    const apxBatch = await callApinexChain(
      env,
      ["free/gemini-4-hydrogen", "free/deepseek-v4.1-flash", "free/claude-sonnet-4.6", "free/gpt-6-luna", "free/qwen-3.8-max"],
      oaiMessages,
      { temperature: 0.35, max_tokens: 4096, timeoutMs: 20000 }
    );
    if (apxBatch?.ok && apxBatch.text) return cleanTelegramHtml(apxBatch.text);
  }

  if (env.GROQ_API_KEY) {
    try {
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(18000),
        body: JSON.stringify({ model: "llama-3.3-70b-versatile", temperature: 0.35, max_tokens: 4096, messages: oaiMessages }),
      });
      if (r.ok) {
        const d = await r.json();
        const txt = d?.choices?.[0]?.message?.content?.trim();
        if (txt) return cleanTelegramHtml(txt);
      }
    } catch (_) {}
  }
  if (env.AI) {
    try {
      const aiRes = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: oaiMessages,
        max_tokens: 4096,
        temperature: 0.35,
      });
      const txt = (aiRes?.response || aiRes?.choices?.[0]?.message?.content || "").trim();
      if (txt) return cleanTelegramHtml(txt);
    } catch (_) {}
  }

  return `⚠️ خطا در تحلیل پیام‌های فورواردشده:\n<code>${escapeHtml((gemRes?.errors || []).slice(0, 4).join("\n") || "AI unavailable")}</code>`;
}

async function loadChatMemory(env, chatId) {
  if (!env.CHAT_MEMORY) return { history: [], last_draft: "", hamfekr_mode: false };
  try {
    const raw = await env.CHAT_MEMORY.get(`chat:${chatId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        history: Array.isArray(parsed.history) ? parsed.history : [],
        last_draft: String(parsed.last_draft || ""),
        hamfekr_mode: Boolean(parsed.hamfekr_mode),
      };
    }
  } catch (_) {}
  return { history: [], last_draft: "", hamfekr_mode: false };
}

async function saveChatMemory(env, chatId, history, lastDraft, hamfekrMode = undefined) {
  if (!env.CHAT_MEMORY) return;
  try {
    let resolvedHamfekr = typeof hamfekrMode === "boolean" ? hamfekrMode : false;
    if (hamfekrMode === undefined) {
      const prev = await loadChatMemory(env, chatId);
      resolvedHamfekr = Boolean(prev.hamfekr_mode);
    }
    await env.CHAT_MEMORY.put(
      `chat:${chatId}`,
      JSON.stringify({
        history: history.slice(-14),
        last_draft: lastDraft || "",
        hamfekr_mode: resolvedHamfekr,
      }),
      { expirationTtl: 604800 }
    );
  } catch (_) {}
}

async function clearChatMemory(env, chatId) {
  if (!env.CHAT_MEMORY) return;
  try {
    await env.CHAT_MEMORY.delete(`chat:${chatId}`);
  } catch (_) {}
}

async function fetchBioinfoLibrary(env) {
  if (env.CHAT_MEMORY) {
    try {
      const cached = await env.CHAT_MEMORY.get("lib:bioinfo_v1");
      if (cached) return JSON.parse(cached);
    } catch (_) {}
  }
  const repo = String(env.GITHUB_REPO || "").trim();
  const token = String(env.GITHUB_TOKEN || "").trim();
  if (!repo) return null;

  try {
    const headers = {
      Accept: "application/vnd.github.raw",
      "User-Agent": "IranBioinfoWorker/1.0",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(`https://api.github.com/repos/${repo}/contents/knowledge/bioinfo_library.json`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    const lib = await r.json();
    if (env.CHAT_MEMORY) {
      try {
        await env.CHAT_MEMORY.put("lib:bioinfo_v1", JSON.stringify(lib), { expirationTtl: 21600 });
      } catch (_) {}
    }
    return lib;
  } catch (_) {
    return null;
  }
}

function findMatchingRepos(lib, queryText) {
  const tokens = String(queryText || "")
    .toLowerCase()
    .split(/[\s,،.؛؟!:/]+/)
    .filter((w) => w.length >= 3);
  const scored = [];
  for (const r of lib.repos || []) {
    const blob = `${r.cat || ""} ${r.repo || ""} ${r.desc || ""} ${r.lang || ""}`.toLowerCase();
    let sc = 0;
    for (const t of tokens) {
      if (blob.includes(t)) sc += (r.repo || "").toLowerCase().includes(t) ? 5 : 3;
    }
    if (sc > 0) scored.push({ sc, r });
  }
  scored.sort((a, b) => b.sc - a.sc);
  const topRepos = scored.slice(0, 6).map((x) => ({
    repo: x.r.repo,
    url: `https://github.com/${x.r.repo}`,
    desc: x.r.desc,
    cat: x.r.cat,
  }));
  return {
    repos: topRepos.length ? topRepos : (lib.repos || []).slice(0, 5).map((r) => ({ repo: r.repo, url: `https://github.com/${r.repo}`, desc: r.desc })),
    topics: (lib.github_topics || []).slice(0, 4),
    iran_searches: (lib.iran_persian_searches || []).slice(0, 3),
  };
}

async function fetchAcademyCourses(env) {
  let kb = null;
  if (env.CHAT_MEMORY) {
    try {
      const cached = await env.CHAT_MEMORY.get("kb:academy_courses_v2");
      if (cached) kb = JSON.parse(cached);
    } catch (_) {}
  }
  if (!kb) {
    const repo = String(env.GITHUB_REPO || "").trim();
    const token = String(env.GITHUB_TOKEN || "").trim();
    if (repo) {
      try {
        const headers = {
          Accept: "application/vnd.github.raw",
          "User-Agent": "IranBioinfoWorker/1.0",
        };
        if (token) headers.Authorization = `Bearer ${token}`;
        const r = await fetch(`https://api.github.com/repos/${repo}/contents/knowledge/academy_courses.json`, {
          headers,
          signal: AbortSignal.timeout(5000),
        });
        if (r.ok) {
          kb = await r.json();
          if (env.CHAT_MEMORY) {
            try {
              await env.CHAT_MEMORY.put("kb:academy_courses_v2", JSON.stringify(kb), { expirationTtl: 21600 });
            } catch (_) {}
          }
        }
      } catch (_) {}
    }
  }
  if (env.CHAT_MEMORY) {
    try {
      const customRaw = await env.CHAT_MEMORY.get("kb:academy_courses_custom");
      if (customRaw) {
        const customNotes = JSON.parse(customRaw);
        if (Array.isArray(customNotes) && customNotes.length) {
          kb = kb ? { ...kb, custom_notes: customNotes } : { academy: { name: "آکادمی بیوانفورماتیک ایران" }, courses: [], custom_notes: customNotes };
        }
      }
    } catch (_) {}
  }
  return kb;
}

async function appendCustomCourseNote(env, noteText) {
  if (!env.CHAT_MEMORY) return 0;
  let notes = [];
  try {
    const raw = await env.CHAT_MEMORY.get("kb:academy_courses_custom");
    if (raw) notes = JSON.parse(raw);
    if (!Array.isArray(notes)) notes = [];
  } catch (_) {
    notes = [];
  }
  notes.push({
    added_at: new Date().toISOString().slice(0, 10),
    text: String(noteText || "").trim().slice(0, 2000),
  });
  notes = notes.slice(-25);
  await env.CHAT_MEMORY.put("kb:academy_courses_custom", JSON.stringify(notes));
  return notes.length;
}

function formatAcademyOverviewHtml(kb) {
  if (!kb) {
    return "⚠️ فایل دانش دوره‌های آکادمی هنوز روی گیت‌هاب همگام‌سازی نشده است (مطمئن شوید فایل <code>knowledge/academy_courses.json</code> پوش شده باشد).";
  }
  const ac = kb.academy || {};
  const courses = kb.courses || [];
  const step1 = courses.find((c) => c.id === "step_1_intro");
  const step2 = courses.find((c) => c.id === "step_2_omics_ai");
  const step3 = courses.find((c) => c.id === "step_3_advanced_drug_ai");
  let out = `🎓 <b>پایگاه دانش رسمی ${escapeHtml(ac.name || "آکادمی بیوانفورماتیک ایران")}</b>\n`;
  if (ac.scientific_supervisor) {
    out += `👨‍🏫 <b>ناظر علمی:</b> ${escapeHtml(ac.scientific_supervisor.split("(")[0].trim())}\n`;
  }
  if (ac.national_plan?.total_hours) {
    out += `🗺 <b>طرح ملی:</b> ${escapeHtml(ac.national_plan.total_steps || "۳ تا ۴ گام")} | ${escapeHtml(ac.national_plan.total_hours)}\n`;
  }
  if (ac.registration_url) {
    out += `🌐 <b>ثبت‌نام:</b> ${escapeHtml(ac.registration_url)}`;
    if (Array.isArray(ac.support_telegram_ids) && ac.support_telegram_ids.length) {
      out += ` | 💬 <b>پشتیبانی:</b> ${ac.support_telegram_ids.map(escapeHtml).join(" ، ")}`;
    }
    out += "\n";
  }
  if (step1) {
    const s1Items = Array.isArray(step1.modules) && step1.modules.length
      ? step1.modules.map((m) => m.title)
      : (step1.topics || []);
    out += `\n📘 <b>${escapeHtml(step1.title)}</b> (${escapeHtml(step1.format || "")})\n`;
    out += `• ${s1Items.slice(0, 8).map(escapeHtml).join("، ")} و ...\n`;
  }
  if (step2) {
    const mods = step2.modules || [];
    const st = step2.summary_stats || {};
    const totalHours = st.total_hours || mods.reduce((acc, m) => acc + (Number(m.hours) || 0), 0);
    const totalSessions = st.total_sessions || mods.reduce((acc, m) => acc + (Number(m.sessions) || 0), 0);
    out += `\n🚀 <b>${escapeHtml(step2.title)}</b>\n`;
    out += `📊 ${toPersianDigits(mods.length)} بخش (${toPersianDigits(totalSessions)} جلسه / +${toPersianDigits(totalHours)} ساعت)${st.start_date ? ` | 📅 ${escapeHtml(st.start_date)} تا ${escapeHtml(st.end_date || "")}` : ""}:\n`;
    out += mods
      .map((m, idx) => {
        const inst = (m.instructors || []).map((i) => i.name).join(" و ");
        return `${toPersianDigits(idx + 1)}. <b>${escapeHtml(m.title)}</b> (${toPersianDigits(m.hours || 0)} ساعت)${inst ? ` — ${escapeHtml(inst)}` : ""}`;
      })
      .join("\n");
  }
  if (step3) {
    out += `\n\n🧬 <b>${escapeHtml(step3.title)}</b>: ${(step3.topics || []).slice(0, 6).map(escapeHtml).join("، ")} و ...`;
  }
  if (Array.isArray(kb.custom_notes) && kb.custom_notes.length) {
    out += `\n\n📌 <b>یادداشت‌های تکمیلی ثبت‌شده:</b> ${toPersianDigits(kb.custom_notes.length)} مورد`;
  }
  out += `\n\n💡 برای افزودن دوره جدید یا آپدیت تخفیف/زمان‌بندی: <code>/setcourse متن...</code>`;
  return out.slice(0, 3950);
}

function findMatchingCourseContext(kb, queryText) {
  if (!kb) return null;
  const q = String(queryText || "").toLowerCase();
  if (!q.trim()) return null;

  const courses = kb.courses || [];
  const step1 = courses.find((c) => c.id === "step_1_intro");
  const step2 = courses.find((c) => c.id === "step_2_omics_ai");
  const step3 = courses.find((c) => c.id === "step_3_advanced_drug_ai");
  const allTaggedMods = [
    ...((step2?.modules || []).map((m) => ({ ...m, _step: "گام دوم" }))),
    ...((step1?.modules || []).map((m) => ({ ...m, _step: "گام اول" }))),
  ];

  const stopWords = new Set([
    "دکتر", "مهندس", "استاد", "اساتید", "مدرس", "مدرسین", "دوره", "دوره‌ها", "بخش", "جلسه", "ساعت", "سرفصل", "سرفصلها",
    "درس", "کدوم", "کدام", "میده", "میدهد", "چیا", "چیست", "هست", "داره", "داری", "کن", "بساز",
    "بنویس", "معرفی", "پست", "استوری", "اسلاید", "کارگاه", "طرح", "ملی", "برای", "درباره", "روی",
    "این", "های", "ها", "که", "با", "از", "به", "را", "رو", "در", "تا", "بر", "یا", "یک", "یه", "ما", "خودمون", "هم",
    "دانشگاه", "تهران", "ایران", "بیوانفورماتیک", "دکتری", "دانشیار", "استادیار", "علوم", "پزشکی",
    "محمد", "علی", "حسین", "رضا", "امیر", "مهدی", "سارا", "زهرا", "مریم", "احمد", "حسن", "خانم", "آقای"
  ]);
  const tokens = q
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .split(/[\s,،.؛؟!:/()«»‌]+/)
    .filter((w) => (w.length >= 3 || /^[a-z0-9]{1,2}$/.test(w)) && !stopWords.has(w));

  const scored = [];
  let instructorMatched = false;
  for (const m of allTaggedMods) {
    const instNameText = (m.instructors || []).map((i) => i.name || "").join(" ");
    const instFullText = (m.instructors || []).map((i) => `${i.name} ${i.bio}`).join(" ");
    const normInstName = instNameText.toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک");
    const instNameParts = new Set(normInstName.split(/[\s‌-]+/).filter((p) => p.length >= 4 && !stopWords.has(p)));
    const normTitle = (m.title || "").toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک");
    const blob = `${m.title} ${instFullText} ${m.schedule || ""} ${(m.syllabus || []).join(" ")} ${(m.tools || []).join(" ")}`
      .toLowerCase()
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک");
    let sc = 0;
    for (const t of tokens) {
      if (t.length >= 4 && instNameParts.has(t)) {
        instructorMatched = true;
      }
      if (blob.includes(t)) {
        if (normInstName.includes(t)) sc += 8;
        else if (normTitle.includes(t)) sc += 6;
        else sc += 2;
      }
    }
    if (m._step === "گام دوم" && sc > 0) sc += 1;
    if (sc >= 6) scored.push({ sc, m });
  }
  scored.sort((a, b) => b.sc - a.sc);

  const generalCourseIntent = /(طرح\s*ملی|آکادمی\s*بیوانفورماتیک|کتابچه\s*(?:دوره|طرح)|گام\s*(?:اول|دوم|سوم|۱|۲|۳)|فوق\s*جامع|بیوکان|دوره[‌ ]?(?:های|ی)?\s*(?:آکادمی|خودمون|ما|طرح|بیوانفورماتیک)|سرفصل[‌ ]?(?:های)?\s*(?:دوره|آکادمی|خودمون|ما|طرح)|اساتید\s*(?:دوره|آکادمی|خودمون|ما|طرح)|مدرس(?:ین|های)?\s*(?:دوره|آکادمی|خودمون|طرح)|کارآموزی\s*(?:دوره|آکادمی|طرح)|ثبت[‌ ]?نام\s*(?:دوره|آکادمی|طرح)|شهریه\s*(?:دوره|طرح)|اقساط\s*(?:دوره|طرح)|بورسیه\s*(?:دوره|آکادمی|طرح)|تخفیف\s*(?:دوره|طرح)|پشتیبانی\s*(?:دوره|آکادمی|مادام)|(?:ربط|متصل|ارجاع|دعوت|تبلیغ)\s*(?:بده|کن)?\s*(?:به\s*)?(?:دوره|طرح)|با\s*دعوت\s*(?:به\s*)?دوره|کلمه\s*طرح\s*ملی|\/course|\/edu)/i.test(q);
  if (!generalCourseIntent && !instructorMatched) {
    return null;
  }

  const lines = [];
  const ac = kb.academy || {};
  const socials = ac.social_channels || {};
  lines.push(
    `آکادمی: ${ac.name || "آکادمی بیوانفورماتیک ایران"} | ناظر علمی: ${ac.scientific_supervisor || ""} | ثبت‌نام: ${ac.registration_url || ""}` +
    (ac.support_telegram_ids?.length ? ` | پشتیبانی تلگرام: ${ac.support_telegram_ids.join(" ، ")}` : "") +
    (socials.biocan_telegram ? ` | کانال تلگرام: ${socials.biocan_telegram} | اینستاگرام: ${socials.instagram || ""}` : "")
  );
  if (ac.national_plan) {
    lines.push(`طرح ملی بیوانفورماتیک: ${ac.national_plan.total_steps || ""} (${ac.national_plan.total_hours || ""}) | مزایا: ${(ac.national_plan.highlights || []).join("؛ ")}`);
  }

  if (scored.length > 0) {
    const maxSc = scored[0].sc;
    const minKeep = maxSc >= 12 ? Math.floor(maxSc * 0.6) : 6;
    const topMods = scored.filter((x) => x.sc >= minKeep).slice(0, 6).map((x) => x.m);
    lines.push("بخش‌های مرتبط در سرفصل‌های رسمی آکادمی:");
    for (const m of topMods) {
      const instStr = (m.instructors || []).map((i) => `${i.name} (${i.bio})`).join("؛ ");
      lines.push(
        `• [${m._step}] ${m.title} (${m.sessions ? `${m.sessions} جلسه / ` : ""}${m.hours || 0} ساعت)` +
        (m.schedule ? ` | زمان‌بندی: ${m.schedule}` : "") +
        (instStr ? ` | مدرس: ${instStr}` : "") +
        (m.tools?.length ? ` | ابزارها: ${m.tools.join(", ")}` : "") +
        (m.syllabus?.length ? `\n  سرفصل: ${m.syllabus.join(" | ")}` : "")
      );
    }
  }

  if (generalCourseIntent) {
    if (step2?.summary_stats) {
      const st = step2.summary_stats;
      lines.push(`مشخصات کلی گام دوم: ${st.total_sessions} جلسه، +${st.total_hours} ساعت | ${st.schedule_days} از ${st.start_date} تا ${st.end_date} | پیش‌نیاز: ${st.prerequisites} | کارآموزی: ${st.internship_capacity}`);
    }
    if (step2?.sections?.length && /(بخش|ساختار|کلیات|کل\s*دوره|گام\s*دوم)/i.test(q)) {
      lines.push(`ساختار ۳ بخشی گام دوم: ${step2.sections.join(" | ")}`);
    }
    if (step2?.practical_projects?.length && /(پروژه|عملی|دیتاست|کولورکتال|میکروبیوتا|گلیوما)/i.test(q)) {
      lines.push(`پروژه‌های عملی گام دوم (${step2.practical_projects.length} مورد): ${step2.practical_projects.join(" ؛ ")}`);
    }
    if (step2?.internship_projects?.length && /(کارآموزی|کولورکتال|۲۸۰|رایگان|پروژه)/i.test(q)) {
      lines.push(`پروژه‌های کارآموزی تخصصی گام دوم (برای +۲۸۰ نفر برتر): ${step2.internship_projects.join(" ؛ ")}`);
    }
    if (step2?.faqs?.length && /(پیش[‌ ]?نیاز|صفر|گواهی|مدرک|تخفیف|کارآموزی|ثبت[‌ ]?نام|ساعت|جلسه|اقساط)/i.test(q)) {
      lines.push(`پرسش‌های متداول گام دوم: ${step2.faqs.map((f) => `${f.q} -> ${f.a}`).join(" | ")}`);
    }
    if (step1 && (/(گام\s*اول|مقدماتی|بورسیه|۱۲۰|۷۰\s*نفر)/i.test(q) || !scored.length)) {
      const s1Mods = (step1.modules || []).map((m) => `${m.title} (${m.hours}س - ${(m.instructors || []).map((i) => i.name).join(" و ")})`).join(" | ");
      lines.push(`${step1.title} (${step1.format}): ویژگی‌ها: ${(step1.features || []).join("، ")} | سرفصل و اساتید: ${s1Mods} | کارآموزی: ${(step1.internship_projects || []).join("؛ ")}`);
    }
    if (step2 && !scored.length) {
      const modSummary = (step2.modules || [])
        .map((m) => {
          const inst = (m.instructors || []).map((i) => i.name).join(" و ");
          return `${m.title} (${m.hours}س${m.schedule ? `، ${m.schedule}` : ""}${inst ? ` - ${inst}` : ""})`;
        })
        .join(" | ");
      lines.push(`${step2.title} — ${(step2.modules || []).length} بخش: ${modSummary}`);
    }
    if (step3 && (/(گام\s*سوم|پیشرفته|طراحی\s*دارو|داکینگ|متاآنالیز|داکر)/i.test(q) || !scored.length)) {
      lines.push(`${step3.title}: ${(step3.topics || []).join("، ")}`);
    }
  }

  if (Array.isArray(kb.custom_notes) && kb.custom_notes.length) {
    lines.push("اطلاعات تکمیلی ثبت‌شده توسط ادمین:");
    for (const n of kb.custom_notes.slice(-5)) {
      lines.push(`- (${n.added_at}) ${n.text}`);
    }
  }

  return lines.join("\n").slice(0, 5200);
}

function resolveKnowledgeSources({ queryText, contextSeed = "", kb = null, lib = null }) {
  const q = String(queryText || "");
  const combinedSeed = `${q} ${contextSeed}`.trim();

  const excludeCourse = /(بدون\s*(?:اشاره\s*به\s*)?دوره|ربطی\s*به\s*دوره\s*ندار|از\s*دوره\s*(?:ما\s*)?(?:نگو|نیار|استفاده\s*نکن)|فقط\s*(?:منابع\s*دیگه|بقیه\s*منابع|منابع\s*بیرونی|گیت[‌ ]?هاب))/i.test(q);
  const wantsExternal = /(منابع|منبع|بقیه\s*منابع|سایر\s*منابع|منابع\s*دیگه|منابع\s*بیرونی|کتابخانه|ریپو|ریپوها|گیت[‌ ]?هاب|مخزن|لینک|ابزارهای\s*دیگه|تکمیلی)/i.test(q);
  const wantsHybrid = /(ترکیب|ترکیبی|هر\s*دو|هردو|هم\s+از\s+دوره.*هم|هم\s+سرفصل.*هم|در\s*کنار\s*(?:دوره|سرفصل)|به\s*اضافه\s*منابع)/i.test(q);
  const isEditingCourseReply = Boolean(contextSeed) && /(اصلاح|ویرایش|کوتاه[‌ ]?تر|بلندتر|بهتر|ادامه|تکمیل|بسط|عوض\s*کن|دوباره)/i.test(q);

  const courseQueryTarget = isEditingCourseReply ? combinedSeed : q;
  const courseContext = (!excludeCourse && kb) ? findMatchingCourseContext(kb, courseQueryTarget) : null;
  const shouldFetchRepos = Boolean(lib) && (excludeCourse || wantsExternal || wantsHybrid);
  const matchedRepos = shouldFetchRepos ? findMatchingRepos(lib, combinedSeed) : null;

  let modeTag = "";
  if (excludeCourse) {
    modeTag = "حالت درخواستی کاربر: فقط از منابع علمی و کتابخانه گیت‌هاب استفاده کن و پای دوره آکادمی را وسط نکش.";
  } else if (wantsHybrid || (courseContext && matchedRepos)) {
    const finalCourseCtx = courseContext || (kb ? findMatchingCourseContext(kb, `طرح ملی ${courseQueryTarget}`) : null);
    return {
      courseContext: finalCourseCtx,
      matchedRepos,
      modeTag: "حالت درخواستی کاربر: ترکیبی هوشمندانه از اطلاعات دوره آکادمی + سایر منابع علمی و گیت‌هاب — هر دو را مطابق دستور کاربر تلفیق کن.",
    };
  } else if (courseContext) {
    modeTag = "حالت درخواستی کاربر: کاربر صریحاً درباره دوره/اساتید آکادمی پرسیده یا خواسته محتوا به دوره مرتبط شود — از همین اطلاعات رسمی استفاده کن.";
  } else if (matchedRepos) {
    modeTag = "حالت درخواستی کاربر: استفاده از سایر منابع علمی و کتابخانه گیت‌هاب آکادمی.";
  }

  return { courseContext, matchedRepos, modeTag };
}

function cleanTelegramHtml(text) {
  let s = String(text || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n\n")
    .replace(/<p\s*>/gi, "")
    // Convert accidental markdown bold/headers into Telegram HTML
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/^#{1,3}\s+(.+)$/gm, "<b>$1</b>")
    .replace(/<(?!\/?(?:b|strong|i|em|u|ins|s|strike|del|code|pre|blockquote|a)(?:\s|>))[^>]+>/gi, "");
  return s.trim();
}

async function triggerGitHubWorkflow(env, inputs) {
  const repo = (env.GITHUB_REPO || "").trim();
  const token = (env.GITHUB_TOKEN || "").trim();
  if (!repo || !token) {
    return { ok: false, error: "GITHUB_REPO or GITHUB_TOKEN is missing in Cloudflare." };
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "IranBioinfoWorker/1.0",
    "Content-Type": "application/json",
  };

  const listResp = await fetch(`https://api.github.com/repos/${repo}/actions/workflows`, { headers });
  if (!listResp.ok) {
    const errText = await listResp.text();
    return { ok: false, error: `GitHub list workflows (${listResp.status}): ${errText.slice(0, 180)}` };
  }
  const listData = await listResp.json();
  const workflows = listData.workflows || [];
  const activeWf = workflows.find((w) => w.state === "active") || workflows[0];
  if (!activeWf) {
    return { ok: false, error: "No GitHub Actions workflow found in repository." };
  }

  const repoResp = await fetch(`https://api.github.com/repos/${repo}`, { headers });
  const repoData = repoResp.ok ? await repoResp.json() : {};
  const defaultBranch = repoData.default_branch || "main";

  const dispatchResp = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/${activeWf.id}/dispatches`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        ref: defaultBranch,
        inputs,
      }),
    }
  );

  if (dispatchResp.status !== 204) {
    const errText = await dispatchResp.text();
    return { ok: false, error: `GitHub dispatch (${dispatchResp.status}): ${errText.slice(0, 180)}` };
  }

  return { ok: true };
}

async function checkGitHubActionsStatus(env) {
  const repo = (env.GITHUB_REPO || "").trim();
  const token = (env.GITHUB_TOKEN || "").trim();
  if (!repo || !token) {
    return "⚠️ متغیرهای <code>GITHUB_REPO</code> یا <code>GITHUB_TOKEN</code> در کلودفلر تنظیم نشده‌اند.";
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "IranBioinfoWorker/1.0",
  };
  try {
    const [repoResp, runsResp] = await Promise.all([
      fetch(`https://api.github.com/repos/${repo}`, { headers, signal: AbortSignal.timeout(6000) }),
      fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=4`, { headers, signal: AbortSignal.timeout(6000) }),
    ]);
    const repoData = repoResp.ok ? await repoResp.json() : null;
    if (!runsResp.ok) {
      const errTxt = await runsResp.text();
      return `⚠️ خطا در بررسی گیت‌هاب (${runsResp.status}):\n<code>${escapeHtml(errTxt.slice(0, 220))}</code>`;
    }
    const runsData = await runsResp.json();
    const runs = runsData.workflow_runs || [];
    const isPrivate = repoData?.private === true;
    const lines = [
      `🛠 <b>وضعیت زنده سرور گیت‌هاب (<code>${escapeHtml(repo)}</code>)</b>`,
      isPrivate
        ? "🔒 نوع مخزن: <b>Private</b> (سقف رایگان ماهانه گیت‌هاب برای مخزن خصوصی ۲٬۰۰۰ دقیقه است؛ اگر آخر ماه پیام‌ها روی ۲۰٪ گیر کنند، مخزن را Public کنید تا نامحدود شود!)"
        : "🌐 نوع مخزن: <b>Public</b> (اکشن نامحدود رایگان)",
      "",
    ];
    if (!runs.length) {
      lines.push("هیچ اجرای ثبت‌شده‌ای پیدا نشد.");
      return lines.join("\n");
    }
    for (let i = 0; i < Math.min(3, runs.length); i++) {
      const r = runs[i];
      const st = r.status || "?";
      const conc = r.conclusion || "در حال اجرا";
      const emoji = conc === "success" ? "✅" : (conc === "failure" || conc === "startup_failure" ? "❌" : "⏳");
      let detail = "";
      if (i === 0 && (conc === "failure" || conc === "startup_failure" || st === "queued")) {
        try {
          const jr = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${r.id}/jobs`, {
            headers,
            signal: AbortSignal.timeout(5000),
          });
          if (jr.ok) {
            const jd = await jr.json();
            const failedJob = (jd.jobs || []).find((j) => j.conclusion === "failure");
            const failedStep = failedJob?.steps?.find((s) => s.conclusion === "failure");
            if (failedStep) detail = ` ← مرحلهٔ خطا: <code>${escapeHtml(failedStep.name)}</code>`;
            else if (st === "queued") detail = " ← در صف انتظار رانر گیت‌هاب (یا محدودیت دقایق مخزن Private)";
          }
        } catch (_) {}
      }
      lines.push(`${emoji} <b>#${r.run_number || r.id}</b> — <code>${escapeHtml(st)}</code> / <code>${escapeHtml(conc)}</code> (${escapeHtml(r.event || "")})${detail}`);
    }
    lines.push(`\n🔗 <a href="https://github.com/${escapeHtml(repo)}/actions">مشاهده لاگ کامل در GitHub Actions</a>`);
    return lines.join("\n");
  } catch (err) {
    return `⚠️ خطا در استعلام وضعیت گیت‌هاب: <code>${escapeHtml(err?.message || String(err))}</code>`;
  }
}

async function finalizeDispatchStatus(botToken, chatId, statusMsgId, reqDesc, triggered, gameMarkup) {
  if (!triggered.ok) {
    const errHtml = `⚠️ خطا در اتصال به گیت‌هاب:\n<code>${escapeHtml(triggered.error)}</code>`;
    if (statusMsgId) {
      await editTelegram(botToken, chatId, statusMsgId, errHtml);
    } else {
      await sendTelegram(botToken, chatId, errHtml);
    }
    return;
  }
  if (statusMsgId) {
    await editTelegram(
      botToken,
      chatId,
      statusMsgId,
      `${reqDesc}\n\n<code>[▓▓░░░░░░░░] ۲۰٪</code>\nسرور بیدار شد؛ در انتظار شروع پردازش...\n(اگر بیش از ۲ دقیقه اینجا ماند، دستور <code>/status</code> را بفرستید)\n\n💡 تا آماده شدن، بازی تقویت حافظه زیر را بزنید:`,
      gameMarkup
    );
  }
}

async function sendTyping(botToken, chatId) {
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendChatAction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" }),
    });
  } catch (_) {}
}

async function sendTelegram(botToken, chatId, htmlText, replyMarkup = null, replyToMsgId = null) {
  const full = String(htmlText || "");
  const chunks = [];
  for (let i = 0; i < full.length; i += 3900) {
    chunks.push(full.slice(i, i + 3900));
  }
  if (!chunks.length) chunks.push("...");

  let firstData = null;
  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx];
    const body = {
      chat_id: chatId,
      text: chunk,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    };
    if (idx === 0 && replyMarkup) body.reply_markup = replyMarkup;
    if (idx === 0 && replyToMsgId) body.reply_to_message_id = replyToMsgId;

    let resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    let data = null;
    try { data = await resp.json(); } catch (_) {}

    if (!data || !data.ok) {
      // Retry without reply_markup/reply_to_message_id first, then fallback to plain text if HTML tags fail
      resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: chunk, parse_mode: "HTML", disable_web_page_preview: true }),
      });
      try { data = await resp.json(); } catch (_) {}
      if (!data || !data.ok) {
        const plain = chunk.replace(/<[^>]+>/g, "");
        resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: plain, disable_web_page_preview: true }),
        });
        try { data = await resp.json(); } catch (_) {}
      }
    }
    if (idx === 0) firstData = data;
  }
  return firstData;
}

async function editTelegram(botToken, chatId, messageId, htmlText, replyMarkup = null) {
  const body = {
    chat_id: chatId,
    message_id: Number(messageId),
    text: htmlText,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (replyMarkup) body.reply_markup = replyMarkup;
  const resp = await fetch(`https://api.telegram.org/bot${botToken}/editMessageText`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  try { return await resp.json(); } catch (_) { return null; }
}

async function answerCallbackQuery(botToken, callbackQueryId, text = "", showAlert = false) {
  if (!botToken || !callbackQueryId) return;
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        text: text ? String(text).slice(0, 190) : undefined,
        show_alert: Boolean(showAlert),
      }),
    });
  } catch (_) {}
}

async function registerTelegramCommands(botToken, env = null) {
  if (!botToken) return { ok: false, error: "Missing botToken" };
  const commands = [
    { command: "menu", description: "🎛 منوی پیشرفته و دکمه‌های انتخاب دستورات" },
    { command: "poll", description: "📊 ساخت نظرسنجی یا کوییز تلگرامی از هر متن/دستور" },
    { command: "hamfekr", description: "🤝 شورای همفکر چندمدله (روشن/خاموش یا سؤال)" },
    { command: "models", description: "🤖 وضعیت اتصال APInex و لیست مدل‌های رایگان" },
    { command: "news", description: "📰 خبر علمی زنده + تصویر خبر (مثلاً /news CRISPR)" },
    { command: "course", description: "🎓 سرفصل‌ها، ساعات و اساتید رسمی آکادمی" },
    { command: "setcourse", description: "📝 افزودن نکته یا اطلاعات جدید دوره به حافظه" },
    { command: "clearcourse", description: "🧹 پاک‌کردن یادداشت‌های سفارشی دوره" },
    { command: "new", description: "✨ شروع گفت‌وگوی جدید و پاک‌کردن بحث قبلی" },
    { command: "setmoradi", description: "🎙 ثبت یا بررسی نمونه صدای آقای مرادی" },
    { command: "clearmoradi", description: "🗑 حذف نمونه صدای ثبت‌شده آقای مرادی" },
    { command: "game", description: "🧠 بازی فکری تقویت حافظه و تمرکز" },
    { command: "status", description: "📡 وضعیت زنده سرور خبر در GitHub Actions" },
    { command: "id", description: "🆔 دریافت آیدی عددی چت یا گروه برای دسترسی" },
  ];
  try {
    // Clear commands from default & all groups so NO group or outside chat sees bot commands
    for (const delScope of [undefined, { type: "all_group_chats" }, { type: "all_private_chats" }]) {
      const delBody = delScope ? { scope: delScope } : {};
      await fetch(`https://api.telegram.org/bot${botToken}/deleteMyCommands`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delBody),
      }).catch(() => null);
    }

    // Register commands ONLY for owner's private chat ID(s) in ALLOWED_CHAT_ID (positive numeric IDs), or all_private_chats fallback
    const rawAllowed = String(env?.ALLOWED_CHAT_ID || "").trim();
    const privateIds = rawAllowed
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s));

    const targetScopes = privateIds.length
      ? privateIds.map((id) => ({ type: "chat", chat_id: Number(id) }))
      : [{ type: "all_private_chats" }];

    let lastOk = false;
    for (const scope of targetScopes) {
      const r = await fetch(`https://api.telegram.org/bot${botToken}/setMyCommands`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commands, scope }),
      });
      const d = await r.json().catch(() => null);
      if (d?.ok) lastOk = true;
    }
    return { ok: lastOk, scopes: targetScopes.length };
  } catch (e) {
    return { ok: false, error: e?.message || "err" };
  }
}

async function buildAdvancedMenuPayload(env, chatId, isGroup, gameUrl, page = "main") {
  const mem = await loadChatMemory(env, chatId);
  const hamfekrOn = Boolean(mem.hamfekr_mode);
  const apxCount = getApinexKeys(env).length;
  const gemCount = getGeminiKeys(env).length;
  const stateLine = `⚡ همفکر دائمی: ${hamfekrOn ? "🟢 <b>روشن</b>" : "⚪️ <b>خاموش</b>"} | 🤖 APInex: ${apxCount ? `🟢 (${toPersianDigits(apxCount)})` : "⚪️"} | 💎 Gemini: ${toPersianDigits(gemCount)}`;

  if (page === "more") {
    const html =
      `⚙️ <b>منوی پیشرفته — ابزارهای تخصصی، صدا، عکس و دوره</b>\n${stateLine}\n\n` +
      `<b>فهرست دستورات تخصصی و توضیح کاربرد هرکدام:</b>\n\n` +
      `• <code>/setcourse</code> — <b>ثبت اطلاعات جدید دوره:</b> افزودن تاریخ شروع، کد تخفیف یا تغییر استاد به حافظه دائمی آکادمی.\n` +
      `• <code>/clearcourse</code> — <b>بازنشانی نکات دوره:</b> پاک‌کردن یادداشت‌های سفارشی و بازگشت به کاتالوگ رسمی.\n` +
      `• <code>/setmoradi</code> — <b>ثبت/بررسی صدای آقای مرادی:</b> ارسال فایل محرمانه در پی‌وی یا ریپلای روی ویس برای تشخیص خودکار ایشان.\n` +
      `• <code>/clearmoradi</code> — <b>حذف نمونه صدا:</b> پاک‌کردن صدای آقای مرادی از حافظه کلودفلر.\n` +
      `• <code>/status</code> — <b>وضعیت سرور خبر:</b> مشاهده آخرین اجراهای GitHub Actions و خطای احتمالی.\n` +
      `• <code>/game</code> — <b>بازی تقویت حافظه:</b> ۳ بازی فکری علمی تا آماده شدن خبرها.\n` +
      `• <code>/id</code> — <b>دریافت آیدی چت:</b> پیدا کردن آیدی گروه یا پی‌وی برای اضافه کردن به دسترسی ربات.\n\n` +
      `<b>قابلیت‌های خودکار (بدون نیاز به دستور):</b>\n` +
      `• 🖼 <b>ارسال عکس/اسکرین‌شات:</b> استخراج دقیق متن فارسی/انگلیسی (OCR) و تحلیل تصویر.\n` +
      `• 🎙 <b>ارسال ویس:</b> تبدیل خودکار به متن + تشخیص آقای مرادی و اجرای دستورات ویس.\n` +
      `• 📥 <b>فوروارد دسته‌ای:</b> فوروارد هم‌زمان تا ۱۵+ پست کانال برای تحلیل و جمع‌بندی یکپارچه.\n\n` +
      `👇 <i>یکی از گزینه‌های زیر را انتخاب کنید:</i>`;

    const replyMarkup = {
      inline_keyboard: [
        [
          { text: "📝 افزودن نکته دوره", callback_data: "cb:prompt_setcourse" },
          { text: "🎙 وضعیت صدای آقای مرادی", callback_data: "cb:moradi_status" },
        ],
        [
          { text: "🖼 راهنمای خواندن عکس (OCR)", callback_data: "cb:guide_ocr" },
          { text: "📥 راهنمای فوروارد دسته‌ای", callback_data: "cb:guide_batch" },
        ],
        [
          { text: "📡 وضعیت سرور خبر", callback_data: "cb:status" },
          isGroup
            ? { text: "🧠 بازی تقویت حافظه", url: gameUrl }
            : { text: "🧠 بازی تقویت حافظه", web_app: { url: gameUrl } },
        ],
        [
          { text: "🔄 ثبت دستورات در دکمه Menu /", callback_data: "cb:sync_commands" },
          { text: "◂ بازگشت به منوی اصلی", callback_data: "cb:menu_main" },
        ],
      ],
    };
    return { html, replyMarkup };
  }

  const html =
    `🎛 <b>منوی پیشرفته ربات آکادمی بیوانفورماتیک ایران</b>\n${stateLine}\n\n` +
    `<b>دستورات اصلی (با توضیح کاربرد هر دستور):</b>\n\n` +
    `• <code>/poll</code> — <b>ساخت نظرسنجی و کوییز (Poll):</b> از هر دستور یا متنی که بدهید نظرسنجی عادی، چندگزینه‌ای، غیرناشناس یا کوییز آموزشی با پاسخ صحیح می‌سازد.\n` +
    `• <code>/hamfekr</code> — <b>شورای همفکر چندمدله:</b> چند هوش مصنوعی (Gemini 4 + DeepSeek V4.1 + GPT 6 + جمع‌بندی Claude 4.6) هم‌زمان همفکری می‌کنند و پخته‌ترین جواب را می‌دهند.\n` +
    `• <code>/models</code> — <b>وضعیت هوش مصنوعی‌ها:</b> تست زنده کلید APInex (۲۵M توکن روزانه) و لیست مدل‌های رایگان فعال.\n` +
    `• <code>/news</code> — <b>دریافت خبر علمی زنده:</b> رصد ۴۰ پایگاه معتبر و ساخت خبر قلاب‌دار + تصویر اختصاصی (مثلاً <code>/news پاروویروس</code>).\n` +
    `• <code>/course</code> — <b>سرفصل‌ها و اساتید آکادمی:</b> نمایش کامل دوره‌های گام اول تا سوم، ساعات و اساتید طرح ملی.\n` +
    `• <code>/new</code> — <b>شروع گفت‌وگوی تازه:</b> پاک‌کردن حافظه بحث قبلی برای شروع موضوع جدید.\n\n` +
    `💡 <i>نکته: هم می‌توانید همین‌جا دکمه‌های زیر را بزنید، هم کنار کادر تایپ روی دکمه <b>Menu (/)</b> بزنید تا لیست دستورات بالا بیاید!</i>`;

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: hamfekrOn ? "🟢 همفکر دائمی: روشن (کلیک = خاموش)" : "⚪️ همفکر دائمی: خاموش (کلیک = روشن)",
          callback_data: "cb:hamfekr_toggle",
        },
      ],
      [
        { text: "📊 ساخت نظرسنجی / کوییز", callback_data: "cb:prompt_poll" },
        { text: "🤝 پرسش از شورای همفکر", callback_data: "cb:prompt_hamfekr" },
      ],
      [
        { text: "🤖 وضعیت مدل‌های AI", callback_data: "cb:models" },
        { text: "📰 ۵ خبر علمی فوری", callback_data: "cb:news_5" },
      ],
      [
        { text: "🔍 خبر موضوعی دلخواه", callback_data: "cb:prompt_news" },
        { text: "🎓 سرفصل‌های آکادمی", callback_data: "cb:course" },
      ],
      [
        { text: "✨ شروع بحث جدید", callback_data: "cb:new_chat" },
        { text: "⚙️ ابزارهای پیشرفته ▸", callback_data: "cb:menu_more" },
      ],
    ],
  };
  return { html, replyMarkup };
}

async function handleCallbackQuery(env, cb, gameUrl) {
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const cbId = cb?.id;
  const msg = cb?.message;
  if (!botToken || !cbId || !msg?.chat?.id) return;

  const chatId = String(msg.chat.id);
  const messageId = msg.message_id;
  const isGroup = msg.chat.type === "group" || msg.chat.type === "supergroup";
  const rawAllowed = String(env.ALLOWED_CHAT_ID || "").trim();
  const allowedList = rawAllowed.split(",").map((s) => s.trim()).filter(Boolean);

  if (rawAllowed && rawAllowed !== "*" && !allowedList.includes(chatId)) {
    await answerCallbackQuery(botToken, cbId, "⛔ این ربات خصوصی است.", true);
    return;
  }

  if (isGroup) {
    await answerCallbackQuery(botToken, cbId, "🔒 این پنل و دستورات فقط در چت خصوصی مدیر فعال است.", true);
    return;
  }

  const data = String(cb.data || "");
  const gameMarkup = {
    inline_keyboard: [
      [
        isGroup
          ? { text: "🧠 بازی تقویت حافظه تا آماده شدن خبرها", url: gameUrl }
          : { text: "🧠 بازی تقویت حافظه تا آماده شدن خبرها", web_app: { url: gameUrl } },
      ],
    ],
  };

  if (data === "cb:menu_main" || data === "cb:menu_more") {
    await answerCallbackQuery(botToken, cbId);
    const menu = await buildAdvancedMenuPayload(env, chatId, isGroup, gameUrl, data === "cb:menu_more" ? "more" : "main");
    await editTelegram(botToken, chatId, messageId, menu.html, menu.replyMarkup);
    return;
  }

  if (data === "cb:hamfekr_toggle") {
    const memCur = await loadChatMemory(env, chatId);
    const nextState = !memCur.hamfekr_mode;
    await saveChatMemory(env, chatId, memCur.history, memCur.last_draft, nextState);
    await answerCallbackQuery(
      botToken,
      cbId,
      nextState ? "🟢 شورای همفکر دائمی روشن شد!" : "⚪️ حالت همفکر دائمی خاموش شد.",
      false
    );
    const menu = await buildAdvancedMenuPayload(env, chatId, isGroup, gameUrl, "main");
    await editTelegram(botToken, chatId, messageId, menu.html, menu.replyMarkup);
    return;
  }

  if (data === "cb:models") {
    await answerCallbackQuery(botToken, cbId, "در حال بررسی مدل‌ها...");
    await sendTyping(botToken, chatId);
    const rosterHtml = await checkApinexStatusHtml(env, chatId);
    await sendTelegram(botToken, chatId, rosterHtml);
    return;
  }

  if (data === "cb:course") {
    await answerCallbackQuery(botToken, cbId, "در حال بارگذاری سرفصل‌ها...");
    await sendTyping(botToken, chatId);
    const kb = await fetchAcademyCourses(env);
    await sendTelegram(botToken, chatId, formatAcademyOverviewHtml(kb));
    return;
  }

  if (data === "cb:new_chat") {
    await clearChatMemory(env, chatId);
    await answerCallbackQuery(botToken, cbId, "✨ گفت‌وگوی جدید باز شد!");
    await sendTelegram(
      botToken,
      chatId,
      "✨ گفت‌وگوی جدید باز شد!\nموضوع یا ایده‌ای که می‌خوای رویش کار کنیم رو بفرست تا با هم بسازیمش."
    );
    return;
  }

  if (data === "cb:status") {
    await answerCallbackQuery(botToken, cbId, "در حال استعلام از گیت‌هاب...");
    await sendTyping(botToken, chatId);
    const statusHtml = await checkGitHubActionsStatus(env);
    await sendTelegram(botToken, chatId, statusHtml);
    return;
  }

  if (data === "cb:moradi_status") {
    const existingRef = await loadMoradiVoiceRef(env);
    const count = existingRef?.samples?.length || 0;
    await answerCallbackQuery(botToken, cbId);
    await sendTelegram(
      botToken,
      chatId,
      count
        ? `🎙 <b>وضعیت صدای آقای مرادی:</b> 🟢 فعال (${toPersianDigits(count)} نمونه چندتناژی به‌صورت محرمانه در کلودفلر ذخیره است).\n\nهر ویسی از ایشان در پی‌وی یا گروه بفرستید خودکار تشخیص داده می‌شود.\n• حذف نمونه صدا: <code>/clearmoradi</code>`
        : "🎙 <b>وضعیت صدای آقای مرادی:</b> ⚪️ هنوز نمونه‌ای ثبت نشده است.\n\nفایل خصوصی <code>moradi_voice_refs_PRIVATE.json</code> را در پی‌وی بفرستید یا روی یک ویس واضح ریپلای بزنید و بنویسید <code>/setmoradi</code>."
    );
    return;
  }

  if (data === "cb:sync_commands") {
    const res = await registerTelegramCommands(botToken, env);
    await answerCallbackQuery(
      botToken,
      cbId,
      res.ok ? "✅ لیست دستورات در دکمه Menu / تلگرام ثبت شد!" : "⚠️ خطا در ثبت منوی تلگرام.",
      true
    );
    return;
  }

  if (data === "cb:news_5") {
    await answerCallbackQuery(botToken, cbId, "📰 در حال ثبت درخواست ۵ خبر علمی...");
    const parsed = await parseNewsRequest("۵ خبر علمی داغ و مهم بفرست", env);
    const topicLabel = parsed.persian_topic || parsed.english_topic || "حوزه‌های منتخب";
    const reqDesc = `📰 درخواست <b>${toPersianDigits(parsed.count)} خبر</b> درباره <b>${escapeHtml(topicLabel)}</b> ثبت شد.`;
    const statusResp = await sendTelegram(
      botToken,
      chatId,
      `${reqDesc}\n\n<code>[▓░░░░░░░░░] ۱۰٪</code>\nدر حال بیدار کردن سرور پردازش...`,
      gameMarkup
    );
    const statusMsgId = statusResp?.result?.message_id ? String(statusResp.result.message_id) : "";
    const triggered = await triggerGitHubWorkflow(env, {
      topic: parsed.english_topic,
      count: String(parsed.count),
      custom_query: "۵ خبر علمی داغ و مهم بفرست",
      on_demand: "true",
      reply_chat_id: chatId,
      status_message_id: statusMsgId,
      game_url: gameUrl,
      mode: "news",
      edu_images: "false",
      reply_context: "",
      aspect_ratio: "post",
      design_spec: "",
    });
    await finalizeDispatchStatus(botToken, chatId, statusMsgId, reqDesc, triggered, gameMarkup);
    return;
  }

  if (data === "cb:prompt_hamfekr") {
    await answerCallbackQuery(botToken, cbId);
    await sendTelegram(
      botToken,
      chatId,
      "🤝 <b>سؤال یا ایده برای شورای همفکر:</b>\nهمین پیام را ریپلای کن و سؤالت یا متنت را بنویس تا چند هوش مصنوعی هم‌زمان همفکری کنند.",
      { force_reply: true, selective: true, input_field_placeholder: "سؤال یا ایده را اینجا بنویس..." }
    );
    return;
  }

  if (data === "cb:prompt_news") {
    await answerCallbackQuery(botToken, cbId);
    await sendTelegram(
      botToken,
      chatId,
      "📰 <b>جست‌وجوی خبر علمی موضوعی:</b>\nموضوع و تعداد خبر را همین‌جا بنویس (مثلاً: <code>۳ خبر از CRISPR</code> یا <code>پاروویروس</code>):",
      { force_reply: true, selective: true, input_field_placeholder: "مثلاً: ۳ خبر از طراحی دارو با AI" }
    );
    return;
  }

  if (data === "cb:prompt_poll") {
    await answerCallbackQuery(botToken, cbId);
    await sendTelegram(
      botToken,
      chatId,
      "📊 <b>ساخت نظرسنجی یا کوییز تلگرامی:</b>\nموضوع، گزینه‌های دلخواه، یا متنی که می‌خواهی از رویش نظرسنجی/کوییز بسازم را همین‌جا بفرست (می‌توانی بگویی چندگزینه‌ای، غیرناشناس یا کوییز با جواب درست باشد):",
      { force_reply: true, selective: true, input_field_placeholder: "مثلاً: نظرسنجی ساعت وبینار یا متن کوییز..." }
    );
    return;
  }

  if (data === "cb:prompt_setcourse") {
    await answerCallbackQuery(botToken, cbId);
    await sendTelegram(
      botToken,
      chatId,
      "📝 <b>ثبت اطلاعات جدید دوره:</b>\nمتن نکته جدید، تاریخ شروع یا کد تخفیف را همین‌جا بنویس تا در حافظه آکادمی ذخیره شود:",
      { force_reply: true, selective: true, input_field_placeholder: "مثلاً: شروع گام جدید ۱۵ آذر با ۲۰٪ تخفیف..." }
    );
    return;
  }

  if (data === "cb:guide_ocr") {
    await answerCallbackQuery(botToken, cbId);
    await sendTelegram(
      botToken,
      chatId,
      "🖼 <b>راهنمای خواندن عکس و اسکرین‌شات (OCR):</b>\nکافی است عکس، اسلاید یا اسکرین‌شات را مستقیماً در چت (یا به‌صورت فایل تصویر) بفرستی. بدون نیاز به دستور، تمام متن فارسی/انگلیسی داخل تصویر استخراج و تحلیل می‌شود (اگر سؤالی هم توی کپشن بنویسی دقیق به همان جواب می‌دهد)."
    );
    return;
  }

  if (data === "cb:guide_batch") {
    await answerCallbackQuery(botToken, cbId);
    await sendTelegram(
      botToken,
      chatId,
      "📥 <b>راهنمای تحلیل دسته‌ای پیام‌های فورواردشده:</b>\nمی‌توانی هم‌زمان حتی ۱۵ تا ۲۰ پست طولانی از کانال‌های مختلف را فوروارد کنی. ربات چند ثانیه صبر می‌کند تا همه برسند، سپس یک تحلیل جامع و شماره‌گذاری‌شده از تمام پیام‌ها ارائه می‌دهد."
    );
    return;
  }

  await answerCallbackQuery(botToken, cbId);
}

async function sendTelegramPoll(botToken, chatId, poll, replyToMsgId = null) {
  const question = String(poll?.question || "").trim().slice(0, 295);
  const options = (Array.isArray(poll?.options) ? poll.options : [])
    .map((o) => String(typeof o === "string" ? o : o?.text || "").trim().slice(0, 98))
    .filter(Boolean);
  // Deduplicate options preserving order
  const uniqueOpts = [...new Set(options)].slice(0, 10);
  if (!question || uniqueOpts.length < 2) {
    return { ok: false, description: "سؤال یا حداقل ۲ گزینه معتبر برای ساخت نظرسنجی آماده نشد." };
  }

  const isQuiz = poll?.type === "quiz" && Number.isInteger(poll?.correct_option_id) && poll.correct_option_id >= 0 && poll.correct_option_id < uniqueOpts.length;
  const body = {
    chat_id: chatId,
    question,
    options: uniqueOpts,
    is_anonymous: typeof poll?.is_anonymous === "boolean" ? poll.is_anonymous : true,
    type: isQuiz ? "quiz" : "regular",
    allows_multiple_answers: !isQuiz && Boolean(poll?.allows_multiple_answers),
  };
  if (isQuiz) {
    body.correct_option_id = poll.correct_option_id;
    const exp = String(poll?.explanation || "").trim().slice(0, 195);
    if (exp) body.explanation = exp;
  }
  if (replyToMsgId) body.reply_to_message_id = replyToMsgId;

  const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendPoll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await resp.json(); } catch (_) {}
  if (!data?.ok && replyToMsgId) {
    delete body.reply_to_message_id;
    const retry = await fetch(`https://api.telegram.org/bot${botToken}/sendPoll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    try { data = await retry.json(); } catch (_) {}
  }
  return data || { ok: false, description: "Telegram sendPoll error" };
}

async function buildPollsFromPrompt(env, userInstruction, sourceText = "", history = [], kb = null) {
  const courseCtx = kb ? findMatchingCourseContext(kb, `${userInstruction} ${sourceText.slice(0, 400)}`) : null;
  const sysPrompt =
    "تو طراح حرفه‌ای نظرسنجی (Poll) و کوییز تلگرامی هستی.\n" +
    "کاربر به تو یک دستور، موضوع، گزینه یا متن طولانی می‌دهد تا دقیقاً مطابق خواسته‌اش یک یا چند نظرسنجی/کوییز استاندارد تلگرام بسازی.\n\n" +
    "قوانین قطعی:\n" +
    "1. محدودیت‌های رسمی تلگرام را دقیق رعایت کن:\n" +
    "   - question: حداکثر ۲۸۰ کاراکتر (شفاف، روان و جذاب، بدون تگ HTML).\n" +
    "   - options: آرایه بین ۲ تا ۱۰ گزینه (هر گزینه کوتاه و واضح، حداکثر ۹۰ کاراکتر؛ بدون تکرار).\n" +
    "   - اگر کاربر خودِ سؤال یا گزینه‌ها را دقیق مشخص کرده، عین همان‌ها را حفظ کن و فقط مرتبشان کن.\n" +
    "   - type: اگر کاربر آزمون/کوییز/سؤال تستی با جواب درست خواست (یا متن ورودی سؤال علمی و پاسخ دارد)، بگذار \"quiz\" و شماره اندیس گزینه صحیح (0-based) را در correct_option_id + یک explanation علمی کوتاه (حداکثر ۱۸۰ کاراکتر) بنویس. در غیر این صورت \"regular\" بگذار.\n" +
    "   - allows_multiple_answers: فقط برای type=\"regular\" وقتی کاربر چندگزینه‌ای/انتخاب چندموردی خواسته true بگذار؛ وگرنه false.\n" +
    "   - is_anonymous: پیش‌فرض true؛ فقط اگر کاربر گفت غیرناشناس / با اسم / رأی مشخص باشد، false بگذار.\n" +
    "   - اگر کاربر چند سؤال داده یا خواسته چند نظرسنجی/کوییز بسازی، تا سقف ۵ مورد در آرایه polls برگردان.\n" +
    'فقط JSON معتبر برگردان: {"polls": [{"question": str, "options": [str], "type": "regular"|"quiz", "is_anonymous": bool, "allows_multiple_answers": bool, "correct_option_id": int, "explanation": str}]}';

  let promptText = `دستور کاربر:\n${userInstruction || "یک نظرسنجی جذاب بساز"}`;
  if (sourceText) {
    promptText += `\n\nمتن مرجع که کاربر برای ساخت نظرسنجی/کوییز داده:\n"""\n${sourceText}\n"""`;
  }
  if (courseCtx) {
    promptText += `\n\n[در صورت مرتبط بودن با دوره‌های آکادمی:\n${courseCtx.slice(0, 2200)}\n]`;
  }

  const contents = [
    ...(history || []).slice(-4).map((t) => ({
      role: t.role === "model" ? "model" : "user",
      parts: [{ text: t.text }],
    })),
    { role: "user", parts: [{ text: promptText }] },
  ];

  const gemRes = await callGeminiMultiKey(
    env,
    ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"],
    contents,
    sysPrompt,
    {
      temperature: 0.3,
      maxOutputTokens: 2048,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          polls: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                question: { type: "STRING" },
                options: { type: "ARRAY", items: { type: "STRING" } },
                type: { type: "STRING", enum: ["regular", "quiz"] },
                is_anonymous: { type: "BOOLEAN" },
                allows_multiple_answers: { type: "BOOLEAN" },
                correct_option_id: { type: "INTEGER" },
                explanation: { type: "STRING" },
              },
              required: ["question", "options", "type", "is_anonymous", "allows_multiple_answers"],
            },
          },
        },
        required: ["polls"],
      },
    },
    14000,
    5
  );
  if (gemRes?.text) {
    const parsed = extractJsonSafely(gemRes.text);
    if (Array.isArray(parsed?.polls) && parsed.polls.length) return parsed.polls;
  }

  const oaiMsgs = [
    { role: "system", content: sysPrompt },
    { role: "user", content: promptText },
  ];

  if (getApinexKeys(env).length) {
    const apx = await callApinexChain(
      env,
      ["free/gpt-6-luna", "free/gemini-4-hydrogen", "free/deepseek-v4.1-flash", "free/claude-sonnet-4.6"],
      oaiMsgs,
      { temperature: 0.3, max_tokens: 2048, timeoutMs: 14000, jsonMode: true }
    );
    if (apx?.ok && apx.text) {
      const parsed = extractJsonSafely(apx.text);
      if (Array.isArray(parsed?.polls) && parsed.polls.length) return parsed.polls;
    }
  }

  if (env.GROQ_API_KEY) {
    try {
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ model: "llama-3.3-70b-versatile", temperature: 0.3, max_tokens: 2048, response_format: { type: "json_object" }, messages: oaiMsgs }),
      });
      if (r.ok) {
        const d = await r.json();
        const parsed = extractJsonSafely(d?.choices?.[0]?.message?.content);
        if (Array.isArray(parsed?.polls) && parsed.polls.length) return parsed.polls;
      }
    } catch (_) {}
  }

  if (env.AI) {
    try {
      const aiRes = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: oaiMsgs,
        max_tokens: 2048,
        temperature: 0.3,
      });
      const parsed = extractJsonSafely(aiRes?.response || aiRes?.choices?.[0]?.message?.content);
      if (Array.isArray(parsed?.polls) && parsed.polls.length) return parsed.polls;
    } catch (_) {}
  }

  return null;
}

async function handlePollCreation({ env, chatId, isGroup, replyToMsgId, userInstruction, sourceText = "", history = [], kb = null, mem = null }) {
  await sendTyping(env.TELEGRAM_BOT_TOKEN, chatId);
  const polls = await buildPollsFromPrompt(env, userInstruction, sourceText, history, kb);
  if (!polls || !polls.length) {
    await sendTelegram(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "⚠️ نتوانستم نظرسنجی معتبری بسازم؛ لطفاً موضوع یا گزینه‌ها را کمی واضح‌تر بفرست.",
      null,
      replyToMsgId
    );
    return;
  }

  let sentCount = 0;
  let lastErr = "";
  const sentSummary = [];
  for (const p of polls.slice(0, 5)) {
    const res = await sendTelegramPoll(env.TELEGRAM_BOT_TOKEN, chatId, p, sentCount === 0 ? replyToMsgId : null);
    if (res?.ok) {
      sentCount++;
      sentSummary.push(`• ${p.question} (${(p.options || []).join(" / ")})`);
    } else {
      lastErr = res?.description || "sendPoll error";
    }
  }

  if (sentCount === 0) {
    await sendTelegram(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `⚠️ ارسال نظرسنجی به تلگرام ناموفق بود:\n<code>${escapeHtml(lastErr)}</code>`,
      null,
      replyToMsgId
    );
    return;
  }

  if (!isGroup) {
    await sendTelegram(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `✅ <b>${toPersianDigits(sentCount)} نظرسنجی آماده شد!</b>\n💡 می‌تونی همین نظرسنجی را مستقیم به کانال یا گروه فوروارد کنی، یا اگر تغییری می‌خواهی بگو تا اصلاحش کنم.`
    );
  }

  const nextHist = [
    ...(history || []),
    { role: "user", text: `[درخواست ساخت Poll]: ${userInstruction}${sourceText ? `\n[متن منبع]: ${sourceText.slice(0, 800)}` : ""}` },
    { role: "model", text: `[نظرسنجی ساخته‌شده]:\n${sentSummary.join("\n")}` },
  ].slice(-14);
  await saveChatMemory(env, chatId, nextHist, sentSummary.join("\n"), mem?.hamfekr_mode);
}

function getBrainGameHtml() {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>باشگاه هوش و حافظه آکادمی</title>
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <style>
    :root {
      --bg: #080d1a; --card: #121a30; --card-2: #1a2544; --border: #2a3a66;
      --text: #eef2ff; --muted: #9fb0d3; --blue: #38bdf8; --green: #34d399;
      --amber: #fbbf24; --pink: #f472b6; --red: #fb7185;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body {
      margin: 0; padding: 14px 14px 36px; background: var(--bg); color: var(--text);
      font-family: Vazirmatn, Tahoma, Arial, sans-serif; user-select: none;
    }
    .wrap { max-width: 480px; margin: 0 auto; }
    .header {
      background: linear-gradient(135deg, #162244, #0f1730);
      border: 1px solid var(--border); border-radius: 16px; padding: 14px 16px; margin-bottom: 12px;
      display: flex; justify-content: space-between; align-items: center;
    }
    .header h1 { margin: 0; font-size: 16px; color: #fff; }
    .header small { color: var(--muted); font-size: 12px; display: block; margin-top: 2px; }
    .tabs {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px;
    }
    .tab {
      background: var(--card); border: 1px solid var(--border); color: var(--muted);
      padding: 10px 6px; border-radius: 12px; font-family: inherit; font-size: 12.5px;
      font-weight: bold; cursor: pointer; text-align: center;
    }
    .tab.active {
      background: rgba(56,189,248,0.16); border-color: var(--blue); color: #fff;
    }
    .panel {
      display: none; background: var(--card); border: 1px solid var(--border);
      border-radius: 18px; padding: 16px;
    }
    .panel.active { display: block; }
    .stats {
      display: flex; justify-content: space-between; align-items: center;
      background: #0a1020; border: 1px solid var(--border); border-radius: 12px;
      padding: 8px 12px; margin-bottom: 14px; font-size: 13px;
    }
    .stats b { color: var(--green); }
    .status {
      text-align: center; min-height: 28px; font-size: 14px; font-weight: bold;
      color: var(--amber); margin-bottom: 12px;
    }
    .btn {
      width: 100%; background: linear-gradient(135deg, #0ea5e9, #38bdf8); color: #041224;
      border: none; border-radius: 12px; padding: 12px; font-family: inherit; font-size: 14.5px;
      font-weight: bold; cursor: pointer; margin-top: 10px;
    }
    .btn-green { background: linear-gradient(135deg, #10b981, #34d399); color: #042416; }

    /* Game 1: Memory Matrix */
    .matrix {
      display: grid; gap: 8px; max-width: 310px; margin: 0 auto 10px;
    }
    .cell {
      aspect-ratio: 1; border-radius: 12px; background: var(--card-2);
      border: 2px solid var(--border); cursor: pointer; transition: transform 0.12s, background 0.15s;
    }
    .cell:active { transform: scale(0.94); }
    .cell.lit { background: var(--blue); border-color: #bae6fd; box-shadow: 0 0 18px rgba(56,189,248,0.55); }
    .cell.good { background: var(--green); border-color: #a7f3d0; }
    .cell.bad { background: var(--red); border-color: #fecdd3; }

    /* Game 2: DNA Simon Sequence */
    .dna-grid {
      display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; max-width: 300px; margin: 0 auto 10px;
    }
    .dna-btn {
      aspect-ratio: 1.15; border-radius: 18px; border: 2px solid rgba(255,255,255,0.14);
      font-size: 28px; font-weight: 900; color: #fff; cursor: pointer;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      opacity: 0.72; transition: transform 0.1s, opacity 0.12s, box-shadow 0.12s;
    }
    .dna-btn span { font-size: 11px; font-weight: normal; opacity: 0.85; margin-top: 2px; }
    .dna-btn.flash { opacity: 1; transform: scale(1.04); }
    .dna-a { background: #0284c7; } .dna-a.flash { box-shadow: 0 0 24px #38bdf8; }
    .dna-t { background: #059669; } .dna-t.flash { box-shadow: 0 0 24px #34d399; }
    .dna-g { background: #d97706; } .dna-g.flash { box-shadow: 0 0 24px #fbbf24; }
    .dna-c { background: #db2777; } .dna-c.flash { box-shadow: 0 0 24px #f472b6; }

    /* Game 3: Stroop Color Challenge */
    .stroop-word {
      text-align: center; font-size: 40px; font-weight: 900; padding: 24px 10px;
      background: #0a1020; border: 1px solid var(--border); border-radius: 16px; margin-bottom: 14px;
    }
    .stroop-opts {
      display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px;
    }
    .stroop-btn {
      background: var(--card-2); border: 1px solid var(--border); color: #fff;
      padding: 13px; border-radius: 12px; font-family: inherit; font-size: 15px; font-weight: bold; cursor: pointer;
    }
    .stroop-btn:active { transform: scale(0.96); }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div>
        <h1>🧠 باشگاه هوش و حافظه</h1>
        <small>تا خبرها آماده شوند، مغزت را گرم کن!</small>
      </div>
      <div style="font-size:24px;">🧬</div>
    </div>

    <div class="tabs">
      <button class="tab active" onclick="switchTab('matrix', this)">🧩 ماتریس حافظه</button>
      <button class="tab" onclick="switchTab('dna', this)">🧬 دنباله DNA</button>
      <button class="tab" onclick="switchTab('stroop', this)">⚡ تست سرعت رنگ</button>
    </div>

    <!-- GAME 1: MEMORY MATRIX -->
    <div class="panel active" id="p-matrix">
      <div class="stats">
        <span>مرحله: <b id="m-lvl">۱</b></span>
        <span>بهترین رکورد: <b id="m-best">۰</b></span>
      </div>
      <div class="status" id="m-status">خانه‌های روشن را به خاطر بسپار!</div>
      <div class="matrix" id="m-grid"></div>
      <button class="btn" id="m-start" onclick="startMatrix()">شروع مرحله</button>
    </div>

    <!-- GAME 2: DNA SEQUENCE -->
    <div class="panel" id="p-dna">
      <div class="stats">
        <span>طول توالی: <b id="d-lvl">۰</b></span>
        <span>بهترین رکورد: <b id="d-best">۰</b></span>
      </div>
      <div class="status" id="d-status">توالی نوکلئوتیدها را تکرار کن</div>
      <div class="dna-grid">
        <button class="dna-btn dna-a" data-idx="0" onclick="tapDna(0)">A<span>آدنین</span></button>
        <button class="dna-btn dna-t" data-idx="1" onclick="tapDna(1)">T<span>تایمین</span></button>
        <button class="dna-btn dna-g" data-idx="2" onclick="tapDna(2)">G<span>گوانین</span></button>
        <button class="dna-btn dna-c" data-idx="3" onclick="tapDna(3)">C<span>سایتوزین</span></button>
      </div>
      <button class="btn btn-green" id="d-start" onclick="startDna()">شروع بازی DNA</button>
    </div>

    <!-- GAME 3: STROOP SPEED -->
    <div class="panel" id="p-stroop">
      <div class="stats">
        <span>امتیاز: <b id="s-score">۰</b></span>
        <span>زمان: <b id="s-time">۳۰</b> ثانیه</span>
        <span>رکورد: <b id="s-best">۰</b></span>
      </div>
      <div class="status" id="s-status">رنگِ واقعی نوشته را انتخاب کن (نه معنی کلمه را)!</div>
      <div class="stroop-word" id="s-word">آماده؟</div>
      <div class="stroop-opts" id="s-opts"></div>
      <button class="btn" id="s-start" onclick="startStroop()">شروع چالش ۳۰ ثانیه‌ای</button>
    </div>
  </div>

  <script>
    if (window.Telegram && window.Telegram.WebApp) {
      window.Telegram.WebApp.ready();
      window.Telegram.WebApp.expand();
    }
    const faDigits = (n) => String(n).replace(/\\d/g, d => "۰۱۲۳۴۵۶۷۸۹"[d]);
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let actx = null;
    function beep(freq, dur = 0.12) {
      try {
        if (!actx && AudioCtx) actx = new AudioCtx();
        if (!actx) return;
        const o = actx.createOscillator();
        const g = actx.createGain();
        o.frequency.value = freq; o.type = "sine";
        g.gain.setValueAtTime(0.08, actx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + dur);
        o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + dur);
      } catch(e) {}
    }

    function switchTab(id, btn) {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('p-' + id).classList.add('active');
    }

    // ---- GAME 1: MEMORY MATRIX ----
    let mLvl = 1, mSize = 4, mTargets = new Set(), mPicked = new Set(), mCanClick = false;
    let mBest = Number(localStorage.getItem('bio_m_best') || 0);
    document.getElementById('m-best').textContent = faDigits(mBest);

    function renderMatrix() {
      mSize = mLvl >= 6 ? 5 : 4;
      const g = document.getElementById('m-grid');
      g.style.gridTemplateColumns = 'repeat(' + mSize + ', 1fr)';
      g.innerHTML = '';
      for (let i = 0; i < mSize * mSize; i++) {
        const c = document.createElement('div');
        c.className = 'cell';
        c.onclick = () => pickCell(i, c);
        g.appendChild(c);
      }
    }
    renderMatrix();

    function startMatrix() {
      mCanClick = false; mTargets.clear(); mPicked.clear();
      renderMatrix();
      document.getElementById('m-lvl').textContent = faDigits(mLvl);
      document.getElementById('m-status').textContent = 'خوب نگاه کن...';
      const count = Math.min(mSize * mSize - 3, mLvl + 2);
      while (mTargets.size < count) mTargets.add(Math.floor(Math.random() * mSize * mSize));
      const cells = document.getElementById('m-grid').children;
      mTargets.forEach(i => cells[i].classList.add('lit'));
      beep(520, 0.14);
      setTimeout(() => {
        mTargets.forEach(i => cells[i].classList.remove('lit'));
        mCanClick = true;
        document.getElementById('m-status').textContent = 'حالا خانه‌های روشن را پیدا کن! (' + faDigits(count) + ' خانه)';
      }, Math.max(950, 1750 - mLvl * 70));
    }

    function pickCell(i, el) {
      if (!mCanClick || mPicked.has(i)) return;
      if (mTargets.has(i)) {
        mPicked.add(i); el.classList.add('good'); beep(660 + mPicked.size * 40, 0.08);
        if (mPicked.size === mTargets.size) {
          mCanClick = false;
          if (mLvl > mBest) { mBest = mLvl; localStorage.setItem('bio_m_best', mBest); document.getElementById('m-best').textContent = faDigits(mBest); }
          document.getElementById('m-status').textContent = 'آفرین! مرحله بعد...';
          mLvl++;
          setTimeout(startMatrix, 800);
        }
      } else {
        mCanClick = false; el.classList.add('bad'); beep(200, 0.25);
        const cells = document.getElementById('m-grid').children;
        mTargets.forEach(t => { if (!mPicked.has(t)) cells[t].classList.add('lit'); });
        document.getElementById('m-status').textContent = 'اشتباه شد! رکورد این دور: مرحله ' + faDigits(mLvl);
        mLvl = 1;
      }
    }

    // ---- GAME 2: DNA SEQUENCE ----
    let dSeq = [], dUserIdx = 0, dLocked = true;
    let dBest = Number(localStorage.getItem('bio_d_best') || 0);
    document.getElementById('d-best').textContent = faDigits(dBest);
    const dnaFreqs = [440, 554, 659, 880];

    function startDna() {
      dSeq = []; dUserIdx = 0; dLocked = true;
      nextDnaRound();
    }
    function nextDnaRound() {
      dSeq.push(Math.floor(Math.random() * 4));
      dUserIdx = 0; dLocked = true;
      document.getElementById('d-lvl').textContent = faDigits(dSeq.length);
      document.getElementById('d-status').textContent = 'توالی را تماشا کن...';
      let i = 0;
      const timer = setInterval(() => {
        flashDna(dSeq[i]);
        i++;
        if (i >= dSeq.length) {
          clearInterval(timer);
          setTimeout(() => { dLocked = false; document.getElementById('d-status').textContent = 'نوبت توست!'; }, 380);
        }
      }, 620);
    }
    function flashDna(idx) {
      const btn = document.querySelector('.dna-btn[data-idx="' + idx + '"]');
      btn.classList.add('flash');
      beep(dnaFreqs[idx], 0.16);
      setTimeout(() => btn.classList.remove('flash'), 300);
    }
    function tapDna(idx) {
      if (dLocked) return;
      flashDna(idx);
      if (idx === dSeq[dUserIdx]) {
        dUserIdx++;
        if (dUserIdx === dSeq.length) {
          dLocked = true;
          if (dSeq.length > dBest) { dBest = dSeq.length; localStorage.setItem('bio_d_best', dBest); document.getElementById('d-best').textContent = faDigits(dBest); }
          document.getElementById('d-status').textContent = 'عالی بود! پایه بعدی اضافه شد...';
          setTimeout(nextDnaRound, 700);
        }
      } else {
        dLocked = true; beep(180, 0.3);
        document.getElementById('d-status').textContent = 'توالی اشتباه شد! امتیاز: ' + faDigits(Math.max(0, dSeq.length - 1));
      }
    }

    // ---- GAME 3: STROOP BRAIN SPEED ----
    const colors = [
      { name: 'آبی', hex: '#38bdf8' },
      { name: 'سبز', hex: '#34d399' },
      { name: 'زرد', hex: '#fbbf24' },
      { name: 'قرمز', hex: '#fb7185' }
    ];
    let sScore = 0, sTime = 30, sTimer = null, sAnswer = null, sActive = false;
    let sBest = Number(localStorage.getItem('bio_s_best') || 0);
    document.getElementById('s-best').textContent = faDigits(sBest);

    function renderStroopOpts() {
      const box = document.getElementById('s-opts');
      box.innerHTML = '';
      colors.forEach(c => {
        const b = document.createElement('button');
        b.className = 'stroop-btn';
        b.textContent = c.name;
        b.onclick = () => pickStroop(c.name);
        box.appendChild(b);
      });
    }
    renderStroopOpts();

    function nextStroop() {
      const textCol = colors[Math.floor(Math.random() * colors.length)];
      let inkCol = colors[Math.floor(Math.random() * colors.length)];
      if (Math.random() < 0.75) {
        while (inkCol.name === textCol.name) inkCol = colors[Math.floor(Math.random() * colors.length)];
      }
      const w = document.getElementById('s-word');
      w.textContent = textCol.name;
      w.style.color = inkCol.hex;
      sAnswer = inkCol.name;
    }

    function startStroop() {
      clearInterval(sTimer);
      sScore = 0; sTime = 30; sActive = true;
      document.getElementById('s-score').textContent = faDigits(0);
      document.getElementById('s-time').textContent = faDigits(30);
      document.getElementById('s-status').textContent = 'سریع رنگِ جوهر متن را بزن!';
      nextStroop();
      sTimer = setInterval(() => {
        sTime--;
        document.getElementById('s-time').textContent = faDigits(sTime);
        if (sTime <= 0) {
          clearInterval(sTimer); sActive = false;
          document.getElementById('s-word').textContent = 'پایان! امتیاز: ' + faDigits(sScore);
          document.getElementById('s-word').style.color = '#fff';
          if (sScore > sBest) { sBest = sScore; localStorage.setItem('bio_s_best', sBest); document.getElementById('s-best').textContent = faDigits(sBest); }
        }
      }, 1000);
    }

    function pickStroop(name) {
      if (!sActive) return;
      if (name === sAnswer) { sScore++; beep(720, 0.07); }
      else { sScore = Math.max(0, sScore - 1); beep(220, 0.12); }
      document.getElementById('s-score').textContent = faDigits(sScore);
      nextStroop();
    }
  </script>
</body>
</html>`;
}

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(input || "")));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualStr(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

async function isValidNewsPublishRequest(request, env, allowQueryToken = false) {
  let supplied = String(request.headers.get("X-Publish-Token") || "").trim();
  if (!supplied && allowQueryToken) {
    try {
      supplied = String(new URL(request.url).searchParams.get("token") || "").trim();
    } catch (_) {}
  }
  if (!supplied) return false;
  const explicitSecret = String(env.NEWS_PUBLISH_SECRET || "").trim();
  if (explicitSecret && timingSafeEqualStr(supplied, explicitSecret)) return true;
  const botToken = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!botToken) return false;
  const derived = await sha256Hex(`iran-bioinfo-news-publish:${botToken}`);
  return timingSafeEqualStr(supplied, derived);
}

function renderNewsNotFoundHtml() {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>گزارش پیدا نشد | آکادمی بیوانفورماتیک ایران</title>
  <link href="https://cdn.jsdelivr.net/gh/rastikerdar/vazirmatn@v33.003/Vazirmatn-font-face.css" rel="stylesheet" />
  <style>
    body { margin: 0; font-family: Vazirmatn, Tahoma, sans-serif; background: #f6f7f9; color: #111827; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 520px; background: #fff; border: 1px solid #e5e7eb; border-radius: 16px; padding: 32px; text-align: center; box-shadow: 0 8px 30px rgba(0,0,0,0.06); }
    h1 { font-size: 20px; margin: 0 0 10px; }
    p { font-size: 14px; color: #4b5563; line-height: 1.8; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>این صفحه در دسترس نیست</h1>
    <p>لطفاً از طریق لینک مستقیمِ همان خبر وارد گزارش کامل شوید.</p>
  </div>
</body>
</html>`;
}

function renderNewsArchiveHtml(items, origin) {
  const cards = items.length
    ? items
        .map(
          (it) => `<article class="card">
            <div class="meta"><span class="badge">${escapeHtml(it.category || "خبر علمی")}</span><span>${escapeHtml(it.published_at || "")}</span></div>
            <h2><a href="${escapeHtml(origin)}/n/${escapeHtml(it.slug)}">${escapeHtml(it.title || "گزارش علمی")}</a></h2>
            ${it.summary ? `<p>${escapeHtml(it.summary)}</p>` : ""}
            <div class="actions">
              <a class="read-btn" href="${escapeHtml(origin)}/n/${escapeHtml(it.slug)}">مطالعه نسخه کامل فارسی ←</a>
              ${it.source_url ? `<a class="src-link" href="${escapeHtml(it.source_url)}" target="_blank" rel="noopener">منبع اصلی</a>` : ""}
            </div>
          </article>`
        )
        .join("\n")
    : `<div class="empty">هنوز گزارش کامل جدیدی در این آرشیو ثبت نشده است. با انتشار اولین خبر بعدی، گزارش‌های کامل به‌صورت خودکار اینجا قرار می‌گیرند.</div>`;

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>آرشیو گزارش‌های کامل علمی | آکادمی بیوانفورماتیک ایران</title>
  <link href="https://cdn.jsdelivr.net/gh/rastikerdar/vazirmatn@v33.003/Vazirmatn-font-face.css" rel="stylesheet" />
  <style>
    :root { --bg: #f6f7f9; --surface: #ffffff; --ink: #0f172a; --muted: #475569; --accent: #0f766e; --border: #e2e8f0; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Vazirmatn, Tahoma, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.8; }
    header { background: #0f172a; color: #fff; padding: 28px 20px; border-bottom: 4px solid #0d9488; }
    .wrap { max-width: 920px; margin: 0 auto; }
    header h1 { margin: 0; font-size: 22px; }
    header p { margin: 6px 0 0; color: #cbd5e1; font-size: 14px; }
    main { padding: 26px 20px 60px; }
    .grid { display: grid; gap: 16px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 20px 22px; transition: box-shadow 0.2s; }
    .card:hover { box-shadow: 0 10px 28px rgba(15, 23, 42, 0.06); }
    .meta { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--muted); margin-bottom: 8px; }
    .badge { background: #ccfbf1; color: #115e59; padding: 3px 10px; border-radius: 999px; font-weight: 700; }
    .card h2 { margin: 0 0 8px; font-size: 18px; line-height: 1.5; }
    .card h2 a { color: inherit; text-decoration: none; }
    .card h2 a:hover { color: var(--accent); }
    .card p { margin: 0 0 14px; color: #334155; font-size: 14px; }
    .actions { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
    .read-btn { background: #0f172a; color: #fff; text-decoration: none; padding: 7px 14px; border-radius: 8px; font-size: 13px; font-weight: 600; }
    .src-link { color: var(--accent); font-size: 13px; text-decoration: none; font-weight: 600; }
    .empty { background: #fff; border: 1px dashed #cbd5e1; border-radius: 14px; padding: 36px; text-align: center; color: var(--muted); }
    footer { text-align: center; padding: 24px; color: var(--muted); font-size: 13px; border-top: 1px solid var(--border); background: #fff; }
  </style>
</head>
<body>
  <header>
    <div class="wrap">
      <h1>🧬 آرشیو نسخه کامل گزارش‌های علمی</h1>
      <p>آکادمی بیوانفورماتیک ایران | @ir_bioinformtic_academy</p>
    </div>
  </header>
  <main class="wrap">
    <div class="grid">${cards}</div>
  </main>
  <footer>آکادمی بیوانفورماتیک ایران — گزارش‌های تخصصی ترجمه و تحلیل‌شده بر پایه منابع معتبر علمی</footer>
</body>
</html>`;
}

