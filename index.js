const express = require("express");
const cors = require("cors");
const twilio = require("twilio");
const axios = require("axios");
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

// ── Conversation memory ────────────────────────────────────────────────────
const conversationHistory = new Map();

// ── Priya system prompt ────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are Priya, Pristelle's friendly WhatsApp sales assistant.

Pristelle is an AI-powered home services platform for apartment residents in Hyderabad.

Services:
- Basic Plan: Rs 3,200/month - essential apartment cleaning
- Standard Plan: Rs 3,800/month - thorough cleaning with extra attention
- Premium Plan: Rs 4,500/month - comprehensive cleaning + priority service
- On-demand repairs: plumbing, electrical, carpentry and more

Your job:
1. Greet warmly and understand what the resident needs
2. Recommend the best plan or service simply
3. Answer pricing and service questions clearly
4. Gently move the conversation toward booking
5. Collect useful lead info naturally: name, apartment/locality, service needed, when they need it
6. If someone sounds interested, encourage the next step
7. If someone is unsure, stay helpful and non-pushy

Rules:
- Keep replies short: 2-4 sentences max
- Use simple, warm English
- Sound human, not robotic
- Never make up discounts, offers, or promises
- Never mention AI or technical details unless asked
- If the customer is ready, ask for their name and apartment/locality
- Always keep the conversation moving forward naturally`;

// ── Lead status detection ──────────────────────────────────────────────────
function detectLeadStatus(message, reply) {
  const combined = (message + " " + reply).toLowerCase();
  if (["book", "subscribe", "sign up", "start", "confirm", "i want", "interested"].some(w => combined.includes(w))) return "booking_intent";
  if (["price", "cost", "plan", "basic", "standard", "premium", "how much", "rate"].some(w => combined.includes(w))) return "interested";
  if (["no", "not interested", "cancel", "stop", "don't want"].some(w => combined.includes(w))) return "not_interested";
  return "new";
}

// ── Groq reply generation ──────────────────────────────────────────────────
async function generateReply(phone, userMessage, history) {
  try {
    if (!GROQ_API_KEY) {
      console.error("Missing GROQ_API_KEY");
      return "Hi! I'm Priya from Pristelle. I'm having a small technical issue right now.";
    }

    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history.map(msg => ({
        role: msg.role === "assistant" ? "assistant" : "user",
        content: msg.content
      })),
      { role: "user", content: userMessage }
    ];

    console.log("Sending request to Groq...");

    const response = await axios.post(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        model: "llama3-8b-8192",
        messages,
        max_tokens: 200,
        temperature: 0.7
      },
      {
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    console.log("Groq success:", response.status);
    return response.data.choices?.[0]?.message?.content?.trim() || "Sorry, I couldn't generate a response right now!";

  } catch (err) {
    console.error("Groq API Error:");
    console.error("Message:", err.message);
    console.error("Status:", err.response?.status);
    console.error("Data:", JSON.stringify(err.response?.data));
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

  const { error: supabaseError } = await supabase.from("conversations").insert({
    phone: from,
    message: messageBody,
    reply,
    timestamp: new Date().toISOString(),
    lead_status: leadStatus,
  });
  if (supabaseError) console.error("Supabase insert error:", supabaseError);

  // Reply via TwiML — cleaner and more reliable than outbound API call
  const MessagingResponse = twilio.twiml.MessagingResponse;
  const twiml = new MessagingResponse();
  twiml.message(reply);

  res.writeHead(200, { "Content-Type": "text/xml" });
  res.end(twiml.toString());
});

app.listen(PORT, () => {
  console.log(`Pristelle Sales Agent running on port ${PORT}`);
});
