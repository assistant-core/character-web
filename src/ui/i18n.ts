import type { ConversationErrorCode, Language } from "../app/conversation"
import type { CharacterState } from "../character/behavior"

export interface Strings {
  title: string
  start: string
  end: string
  mute: string
  unmute: string
  captionsOn: string
  captionsOff: string
  language: string
  hint: string
  states: Record<CharacterState, string>
  muted: string
  ended: string
  errors: Record<ConversationErrorCode, string>
}

const vi: Strings = {
  title: "Trợ lý Assistant Core",
  start: "Trò chuyện",
  end: "Kết thúc",
  mute: "Tắt micro",
  unmute: "Bật micro",
  captionsOn: "Hiện phụ đề",
  captionsOff: "Ẩn phụ đề",
  language: "Ngôn ngữ",
  hint: "Nhấn một lần rồi cứ nói tự nhiên. Bạn có thể ngắt lời bất cứ lúc nào.",
  states: {
    idle: "Sẵn sàng trò chuyện",
    connecting: "Đang kết nối…",
    listening: "Mình đang nghe",
    hearing: "Mình đang nghe…",
    thinking: "Để mình nghĩ chút…",
    speaking: "Đang trả lời",
  },
  muted: "Micro đang tắt",
  ended: "Cuộc trò chuyện đã kết thúc",
  errors: {
    microphone_denied: "Cần quyền micro. Hãy cho phép trong thanh địa chỉ rồi thử lại.",
    device_missing: "Không tìm thấy micro. Hãy kết nối micro rồi thử lại.",
    unsupported_browser: "Trình duyệt này chưa hỗ trợ trò chuyện bằng giọng nói.",
    session_failed: "Chưa kết nối được. Vui lòng thử lại sau giây lát.",
    rate_limited: "Bạn thử hơi nhanh. Đợi một chút rồi thử lại nhé.",
    connection_lost: "Mất kết nối. Nhấn để trò chuyện lại.",
    server_error: "Có lỗi khi trả lời. Bạn nói lại giúp mình nhé.",
  },
}

const en: Strings = {
  title: "Assistant Core assistant",
  start: "Talk",
  end: "End",
  mute: "Mute microphone",
  unmute: "Unmute microphone",
  captionsOn: "Show captions",
  captionsOff: "Hide captions",
  language: "Language",
  hint: "Press once, then just talk. Interrupt any time.",
  states: {
    idle: "Ready to talk",
    connecting: "Connecting…",
    listening: "Listening",
    hearing: "Listening…",
    thinking: "Let me think…",
    speaking: "Speaking",
  },
  muted: "Microphone is muted",
  ended: "Conversation ended",
  errors: {
    microphone_denied: "Microphone access is needed. Allow it in the address bar and try again.",
    device_missing: "No microphone found. Connect one and try again.",
    unsupported_browser: "This browser does not support voice conversations yet.",
    session_failed: "Couldn't connect. Please try again in a moment.",
    rate_limited: "That was quick. Wait a moment and try again.",
    connection_lost: "Connection lost. Press to talk again.",
    server_error: "Something went wrong with that reply. Please say it again.",
  },
}

export const STRINGS: Record<Language, Strings> = { vi, en }

/** Vietnamese first; English when the visitor's browser prefers it. */
export function initialLanguage(): Language {
  const fromUrl = new URLSearchParams(location.search).get("lang")
  if (fromUrl === "vi" || fromUrl === "en") return fromUrl
  try {
    const saved = localStorage.getItem("assistant-character:lang")
    if (saved === "vi" || saved === "en") return saved
  } catch {
    // Storage unavailable (private mode): fall through.
  }
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language]
  const first = preferred.find((tag) => /^(vi|en)\b/i.test(tag))
  return first?.toLowerCase().startsWith("en") ? "en" : "vi"
}

export function saveLanguage(language: Language): void {
  try {
    localStorage.setItem("assistant-character:lang", language)
  } catch {
    // Not persisted; the choice still applies to this visit.
  }
}
