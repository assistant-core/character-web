import "./styles.css"

import { Conversation, type ConversationErrorCode, type Language, type VoiceMode } from "./app/conversation"
import { CharacterBehavior } from "./character/behavior"
import { Stage } from "./character/stage"
import { REST_MOUTH } from "./lipsync/mouth"
import { STRINGS, initialLanguage, saveLanguage } from "./ui/i18n"

const SESSION_ENDPOINT = "/api/session"

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const app = $("app")
const callButton = $<HTMLButtonElement>("call")
const callLabel = $("call-label")
const muteButton = $<HTMLButtonElement>("mute")
const statusLine = $("status")
const hint = $("hint")
const captions = $("captions")
const captionUser = $("caption-user")
const captionAssistant = $("caption-assistant")
const captionsToggle = $<HTMLButtonElement>("captions-toggle")
const languageGroup = $("language")

const params = new URLSearchParams(location.search)
const mode: VoiceMode = params.get("mode") === "realtime" ? "realtime" : "standard"
let language: Language = initialLanguage()
let conversation: Conversation | null = null
let lastError: ConversationErrorCode | undefined
let muted = false
let notice: { text: string; until: number } | null = null

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
const stage = new Stage($("stage"))
const behavior = new CharacterBehavior(Date.now() & 0xffff)

// --- Pointer: the character looks where the visitor's attention is -----------------------
let pointer: [number, number] | null = null
let pointerAt = -Infinity
window.addEventListener("pointermove", (event) => {
  const rect = stage.canvas.getBoundingClientRect()
  const x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  const y = -(((event.clientY - rect.top) / rect.height) * 2 - 1) + 0.15
  pointer = [Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y))]
  pointerAt = performance.now()
})
document.addEventListener("pointerleave", () => (pointerAt = -Infinity))

// --- UI -------------------------------------------------------------------------------------
function render(): void {
  const strings = STRINGS[language]
  document.documentElement.lang = language
  document.title = strings.title
  const status = conversation?.status ?? "idle"
  app.dataset.status = status
  const live = status === "live" || status === "connecting"
  callLabel.textContent = live ? strings.end : strings.start
  callButton.setAttribute("aria-label", live ? strings.end : strings.start)
  muteButton.hidden = status !== "live"
  muteButton.setAttribute("aria-label", muted ? strings.unmute : strings.mute)
  muteButton.setAttribute("aria-pressed", String(muted))
  hint.textContent = strings.hint
  captionsToggle.setAttribute("aria-label", captions.hidden ? strings.captionsOn : strings.captionsOff)
  languageGroup.setAttribute("aria-label", strings.language)
  for (const button of languageGroup.querySelectorAll<HTMLButtonElement>("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.lang === language))
    // The session's language is fixed once it starts.
    button.disabled = live
  }
  renderStatus()
}

let shownStatus = ""
function renderStatus(): void {
  const strings = STRINGS[language]
  let text: string
  let error = false
  if (notice && performance.now() < notice.until) {
    text = notice.text
    error = true
  } else if (lastError && conversation?.status !== "live") {
    text = strings.errors[lastError]
    error = true
  } else if (conversation?.status === "ended") {
    text = strings.ended
  } else if (muted && conversation?.status === "live") {
    text = strings.muted
  } else {
    text = strings.states[conversation?.state ?? "idle"]
  }
  const key = `${text}|${error}`
  if (key === shownStatus) return
  shownStatus = key
  statusLine.textContent = text
  statusLine.toggleAttribute("data-error", error)
}

function startConversation(): void {
  lastError = undefined
  notice = null
  muted = false
  captionUser.textContent = ""
  captionAssistant.textContent = ""
  conversation = new Conversation(
    { sessionEndpoint: SESSION_ENDPOINT, mode, language },
    {
      onStatus: (_status, error) => {
        if (error) lastError = error
        render()
      },
      onCaption: (caption) => {
        if (caption.role === "user") {
          captionUser.textContent = caption.text
          captionAssistant.textContent = ""
        } else {
          captionAssistant.textContent = caption.text
        }
      },
      onEmotion: (emotion, seconds) => behavior.setEmotion(emotion, seconds),
      onNotice: (code) => {
        notice = { text: STRINGS[language].errors[code], until: performance.now() + 4000 }
      },
    },
  )
  void conversation.start()
  render()
}

callButton.addEventListener("click", () => {
  const status = conversation?.status
  if (status === "live" || status === "connecting") {
    conversation?.stop()
    render()
  } else {
    startConversation()
  }
})

muteButton.addEventListener("click", () => {
  muted = !muted
  conversation?.setMuted(muted)
  render()
})

captionsToggle.addEventListener("click", () => {
  captions.hidden = !captions.hidden
  captionsToggle.setAttribute("aria-pressed", String(!captions.hidden))
  render()
})

languageGroup.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-lang]")
  if (!button || button.disabled) return
  language = button.dataset.lang as Language
  saveLanguage(language)
  render()
})

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && conversation?.status === "live") {
    conversation.stop()
    render()
  }
})

// --- Render loop ------------------------------------------------------------------------------
let last = performance.now()
function frame(now: number): void {
  const dt = (now - last) / 1000
  last = now
  const state = conversation?.state ?? "idle"
  if (app.dataset.state !== state) app.dataset.state = state
  const micLevel = conversation?.status === "live" && !muted ? conversation.micLevel : 0
  callButton.style.setProperty("--level-scale", micLevel.toFixed(3))
  const pose = behavior.update(dt, {
    state,
    mouth: conversation?.mouth() ?? REST_MOUTH,
    micLevel,
    pointer: now - pointerAt < 2500 ? pointer : null,
    reducedMotion: reducedMotion.matches,
  })
  stage.character.apply(pose.face, pose.body, now / 1000)
  stage.render()
  renderStatus()
  requestAnimationFrame(frame)
}

render()
requestAnimationFrame(frame)

// Debug handle for local tuning: window.__character.behavior.setEmotion("laughing").
if (import.meta.env.DEV) Object.assign(window, { __character: { behavior, stage, get conversation() { return conversation } } })
