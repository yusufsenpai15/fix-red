// ========== AI MODULE (Tanpa API Key — Pollinations AI) ==========
import axios from 'axios';

/**
 * Analisa konten balasan email WhatsApp
 * Return: 'success' | 'error' | 'unknown'
 */
export function analyzeEmailReply(body) {
  const lower = (body || '').toLowerCase();

  const successSignals = [
    'please contact us in our app',
    'contact us in our app',
    'enables us to collect information',
    'understand and resolve your issue',
    'email_button',
    'contact us',
    'wa.me/support',
    'contact us from the app',
  ];

  const errorSignals = [
    'thanks for contacting us',
    'thank you for contacting',
    'appeal the ban',
    'requesting a review is no longer possible',
    'terima kasih telah menghubungi',
    'kami memahami bahwa anda ingin mengajukan banding',
    'make your appeal on the whatsapp app',
    'nomor anda tidak ditemukan',
    'we understand that',
    'permintaan tinjauan tidak dapat lagi dilakukan',
  ];

  for (const sig of successSignals) {
    if (lower.includes(sig)) return 'success';
  }
  for (const sig of errorSignals) {
    if (lower.includes(sig)) return 'error';
  }
  return 'unknown';
}

/**
 * Kirim prompt ke Pollinations AI (gratis, tanpa API key)
 */
export async function askAI(prompt) {
  try {
    const res = await axios.get(
      `https://text.pollinations.ai/${encodeURIComponent(prompt)}`,
      {
        timeout: 12000,
        headers: { 'Accept': 'text/plain', 'User-Agent': 'Mozilla/5.0' },
      }
    );
    const text = typeof res.data === 'string' ? res.data.trim() : null;
    return (text && text.length > 5) ? text : null;
  } catch {
    return null;
  }
}

/**
 * Generate AI response for fix success
 */
export async function generateSuccessAIMessage(nomor) {
  const prompt = `Nomor WhatsApp ${nomor} sudah berhasil di-fix atau banding berhasil. Buatkan pesan singkat ramah seperti asisten bot, beritahu user bahwa banding mereka sepertinya berhasil dan minta mereka cek nomor. Bahasa santai Indonesia. Mulai dengan "👋 Hallo". Maksimal 3 kalimat saja.`;
  const aiReply = await askAI(prompt);
  if (aiReply) return aiReply;
  return `👋 Hallo, kabar gembira nih!\n\nEmail banding kamu sudah dibalas positif, kemungkinan besar nomor kamu sudah berhasil diaktifkan kembali! Coba buka WhatsApp dan cek nomor kamu ya. Kalau masih ada kendala, hubungi admin kami 😊`;
}

/**
 * Generate AI response for fix error/unknown status
 */
export async function generateErrorAIMessage(nomor) {
  const prompt = `Nomor WhatsApp ${nomor} sepertinya masih bermasalah. Buatkan pesan singkat ramah seperti asisten bot, beritahu user bahwa ada kendala dan sarankan coba lagi atau hubungi admin. Bahasa santai Indonesia. Mulai dengan "🤖 Hei". Maksimal 3 kalimat saja.`;
  const aiReply = await askAI(prompt);
  if (aiReply) return aiReply;
  return `🤖 Hei, cek dulu hasil bandingnya ya!\n\nBalasan email menunjukkan ada kendala pada nomor kamu. Coba tunggu beberapa saat lalu coba lagi, atau hubungi admin untuk bantuan lebih lanjut.`;
}
