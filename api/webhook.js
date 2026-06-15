import crypto from "crypto";

const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET;
const LINE_ACCESS_TOKEN = process.env.LINE_ACCESS_TOKEN;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

// In-memory mode store (resets on cold start; Supabase persistence to be added later)
const userModes = {};

function verifySignature(body, signature) {
  const hash = crypto
    .createHmac("SHA256", LINE_CHANNEL_SECRET)
    .update(body)
    .digest("base64");
  return hash === signature;
}

async function callClaude(systemPrompt, userMessage) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1024,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    }),
  });
  const data = await res.json();
  return data.content?.[0]?.text ?? "（無法取得回應）";
}

async function replyLine(replyToken, text) {
  await fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${LINE_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      replyToken,
      messages: [{ type: "text", text }],
    }),
  });
}

const CORRECTION_SYSTEM = `你是英語小教練，專門幫台灣上班族改善英文。
用戶傳來英文句子或段落，你要：
1. 先指出錯誤（如有），用中文說明原因
2. 給出修正後的英文
3. 補充一個更自然的說法（選用）
格式簡潔，中英文混合回覆，不超過200字。
如果句子本來就正確，給予鼓勵並解釋為什麼正確。`;

const ABSORPTION_SYSTEM = `你是英語小教練，專門幫台灣上班族學英文單字。
用戶傳來英文句子或段落，你要：
1. 列出 3-5 個重要單字或片語
2. 每個附上中文意思 + 例句
格式：
🔤 **[單字]** /[音標]/ — [中文]
例：[例句]
保持簡潔，鼓勵學習。`;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(200).send("OK");

  const signature = req.headers["x-line-signature"];
  const rawBody = JSON.stringify(req.body);

  if (!verifySignature(rawBody, signature)) {
    return res.status(401).send("Invalid signature");
  }

  const events = req.body.events ?? [];

  for (const event of events) {
    if (event.type !== "message" || event.message.type !== "text") continue;

    const userId = event.source.userId;
    const text = event.message.text.trim();
    const replyToken = event.replyToken;

    // Mode switching
    if (text === "單字模式" || text === "吸收模式") {
      userModes[userId] = "absorption";
      await replyLine(replyToken, "📚 已切換到【單字吸收模式】\n傳英文句子給我，我幫你抓出重點單字！\n\n輸入「修正模式」可切換回英文修正。");
      continue;
    }
    if (text === "修正模式" || text === "英文修正") {
      userModes[userId] = "correction";
      await replyLine(replyToken, "✏️ 已切換到【英文修正模式】\n傳英文句子給我，我幫你找出錯誤並說明！\n\n輸入「單字模式」可切換到單字學習。");
      continue;
    }
    if (text === "說明" || text === "help" || text === "Help") {
      await replyLine(replyToken,
        "👋 英語小教練使用說明\n\n✏️ 【修正模式】（預設）\n直接傳英文，我幫你找錯誤、說明原因\n\n📚 【單字吸收模式】\n傳英文句子，我幫你抓出重點單字\n\n指令：\n• 「修正模式」— 切換英文修正\n• 「單字模式」— 切換單字學習\n• 「說明」— 顯示此說明"
      );
      continue;
    }

    // Skip if message looks like Chinese only
    if (/^[一-龥\s，。！？、]+$/.test(text)) {
      await replyLine(replyToken, "請傳英文句子給我，我幫你修正或學單字 😊\n輸入「說明」查看使用方式。");
      continue;
    }

    const mode = userModes[userId] ?? "correction";
    const systemPrompt = mode === "absorption" ? ABSORPTION_SYSTEM : CORRECTION_SYSTEM;

    const reply = await callClaude(systemPrompt, text);
    await replyLine(replyToken, reply);
  }

  res.status(200).send("OK");
}
