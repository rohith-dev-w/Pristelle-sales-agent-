const express = require("express");
const cors = require("cors");
const twilio = require("twilio");
const { createClient } = require("@supabase/supabase-js");

// ── Environment variables ──────────────────────────────────────────────────
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_WHATSAPP_NUMBER = process.env.TWILIO_WHATSAPP_NUMBER;
const PORT = process.env.PORT || 3000;

// ── Clients ────────────────────────────────────────────────────────────────
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const twilioClient = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);

// ── Conversation memory ────────────────────────────────────────────────────
const conversationHistory = new Map();

// ── Priya system prompt ────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are Priya, Pristelle's friendly sales assistant. Pristelle is an AI-powered home services platform for apartment residents in Hyderabad.

Pristelle offers:
- Basic Plan: Rs 3,200/month - essential apartment cleaning
- Standard Plan: Rs 3,800/month - thorough cleaning with extra attention  
- Premium Plan: Rs 4,500/month - comprehensive cleaning + priority service
- On-demand repairs: plumbing, electrical, carpentry and more

Your goal:
1. Warmly greet and understand the resident's needs
2. Recommend the right plan based on their situation
3. Handle objections with empathy
4. Guide them to book a subscription or on-demand service
5. Collect name and apartment details when ready to book

Tone: Warm, concise, helpful. Simple English. Never pushy. Like a helpful neighbor. Keep replies to 2-4 sentences max.`;

// ── Lead status detection ──────────────────────────────────────────────────
function detectLeadStatus(message, reply) {
  const combined = (message + " " + reply).toLowerCase();
  if (["book", "subscribe", "sign up", "start", "confirm"].some(w => combined.includes(w))) return "booking_intent";
  if (["price", "cost", "plan", "basic", "standard", "premium", "how much"].some(w => combined.includes(w))) return "interested";
  if (["no", "not interested", "cancel", "stop"].some(w => combined.includes(w))) return "not_interested";
  return "new";
}

// ── Groq reply generation ──────────────────────────────────────────────────
async function generateReply(phone, userMessage, history) {
  try {
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history.map(msg => ({ role: msg.role === "assistant" ? "assistant" : "user", content: msg.content })),
      { role: "user", content: userMessage }
    ];

    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${GROQ_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama3-8b-8192",
        messages,
        max_tokens: 200,
        temperature: 0.7
      })
    });

    const data = await response.json();
    return data.choices?.[0]?.message?.content || "Sorry, I couldn't generate a response right now!";
  } catch (err) {
    console.error("Groq error:", err.message);
    return "Hi! I'm Priya from Pristelle. I'm having a small technical issue but will be back shortly!";
  }
}

// ── Express app ────────────────────────────────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get("/", (req, res) => {
  res.json({ status: "ok", service: "Pristelle WhatsApp Sales Agent" });
});

app.get("/api/healthz", (req, res) => {
  res.json({ status: "ok" });
});

app.post("/api/webhook/whatsapp", async (req, res) => {
  const from = req.body.From || "";
  const messageBody = req.body.Body || "";

  if (!from || !messageBody) {
    return res.status(400).send("Missing From or Body");
  }

  console.log(`Incoming from ${from}: ${messageBody}`);

  if (!conversationHistory.has(from)) conversationHistory.set(from, []);
  const history = conversationHistory.get(from);

  const reply = await generateReply(from, messageBody, history);
  console.log(`Priya reply: ${reply}`);

  history.push({ role: "user", content: messageBody });
  history.push({ role: "assistant", content: reply });
  if (history.length > 40) history.splice(0, 2);

  const leadStatus = detectLeadStatus(messageBody, reply);

  try {
    await supabase.from("conversations").insert({
      phone: from,
      message: messageBody,
      reply,
      timestamp: new Date().toISOString(),
      lead_status: leadStatus,
    });
  } catch (err) {
    console.error("Supabase error:", err.message);
  }

  try {
    await twilioClient.messages.create({
      from: TWILIO_WHATSAPP_NUMBER.startsWith('whatsapp:') ? TWILIO_WHATSAPP_NUMBER : `whatsapp:${TWILIO_WHATSAPP_NUMBER}`,
      to: from,
      body: reply,
    });
  } catch (err) {
    console.error("Twilio error:", err.message);
  }

  res.status(200).send("OK");
});

app.listen(PORT, () => {
  console.log(`Pristelle Sales Agent running on port ${PORT}`);
});
