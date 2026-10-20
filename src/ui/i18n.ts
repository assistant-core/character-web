import type { ConversationErrorCode, Language } from "../app/conversation"
import type { CharacterState } from "../character/behavior"

export interface Strings {
  title: string
  name: string
  /** What the character says before the first call. */
  greeting: string
  start: string
  end: string
  mute: string
  unmute: string
  captionsOn: string
  captionsOff: string
  language: string
  themeDark: string
  themeLight: string
  hint: string
  states: Record<CharacterState, string>
  muted: string
  ended: string
  errors: Record<ConversationErrorCode, string>
}

const vi: Strings = {
  title: "Mochi",
  name: "Mochi",
  greeting: "Xin chào! Mình là Mochi. Mình nói chuyện với bạn nhé?",
  start: "Trò chuyện với Mochi",
  end: "Kết thúc",
  mute: "Tắt micro",
  unmute: "Bật micro",
  captionsOn: "Hiện phụ đề",
  captionsOff: "Ẩn phụ đề",
  language: "Ngôn ngữ",
  themeDark: "Giao diện tối",
  themeLight: "Giao diện sáng",
  hint: "Nhấn một lần rồi cứ nói tự nhiên. Bạn có thể ngắt lời bất cứ lúc nào.",
  states: {
    idle: "Đang chờ bạn",
    connecting: "Đang kết nối…",
    listening: "Bạn nói đi, mình nghe",
    hearing: "Mình đang nghe…",
    thinking: "Để mình nghĩ chút…",
    speaking: "Mochi đang nói",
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
  title: "Mochi",
  name: "Mochi",
  greeting: "Hi there! I'm Mochi. Want to chat?",
  start: "Talk to Mochi",
  end: "End",
  mute: "Mute microphone",
  unmute: "Unmute microphone",
  captionsOn: "Show captions",
  captionsOff: "Hide captions",
  language: "Language",
  themeDark: "Dark theme",
  themeLight: "Light theme",
  hint: "Press once, then just talk. Interrupt any time.",
  states: {
    idle: "Waiting for you",
    connecting: "Connecting…",
    listening: "Go ahead, I'm listening",
    hearing: "Listening…",
    thinking: "Let me think…",
    speaking: "Mochi is talking",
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

export type ThemeChoice = "light" | "dark" | "system"

export function initialTheme(): ThemeChoice {
  try {
    const saved = localStorage.getItem("assistant-character:theme")
    if (saved === "light" || saved === "dark") return saved
  } catch {
    // Storage unavailable: follow the system.
  }
  return "system"
}

export function saveTheme(theme: ThemeChoice): void {
  try {
    if (theme === "system") localStorage.removeItem("assistant-character:theme")
    else localStorage.setItem("assistant-character:theme", theme)
  } catch {
    // Not persisted; the choice still applies to this visit.
  }
}
