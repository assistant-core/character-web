import "./styles.css"

import { Conversation, type ConversationErrorCode, type Language, type VoiceMode } from "./app/conversation"
import { CharacterBehavior, type BehaviorInput } from "./character/behavior"
import { Stage, type Theme } from "./character/stage"
import { REST_MOUTH } from "./lipsync/mouth"
import { STRINGS, initialLanguage, initialTheme, saveLanguage, saveTheme, type ThemeChoice } from "./ui/i18n"

const SESSION_ENDPOINT = "/api/session"

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const app = $("app")
const callButton = $<HTMLButtonElement>("call")
const callLabel = $("call-label")
const muteButton = $<HTMLButtonElement>("mute")
const statusLine = $("status")
const statusPill = $("status-pill")
const hint = $("hint")
const nameLabel = $("name")
const captions = $("captions")
const captionUser = $("caption-user")
const captionAssistant = $("caption-assistant")
const captionsToggle = $<HTMLButtonElement>("captions-toggle")
const themeToggle = $<HTMLButtonElement>("theme-toggle")
const languageGroup = $("language")
const topbar = $("topbar")
const overlay = $("overlay")

const params = new URLSearchParams(location.search)
const mode: VoiceMode = params.get("mode") === "realtime" ? "realtime" : "standard"
let language: Language = initialLanguage()
let themeChoice: ThemeChoice = initialTheme()
let conversation: Conversation | null = null
let lastError: ConversationErrorCode | undefined
let muted = false
let captionsOn = true
let notice: { text: string; until: number } | null = null
/** Before the first call the character greets the visitor in the bubble. */
let greeting = true

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
const darkScheme = window.matchMedia("(prefers-color-scheme: dark)")
const stage = new Stage($("stage"))
const behavior = new CharacterBehavior(Date.now() & 0xffff)
/** Dev-only overrides for tuning the performance without a live call. */
const devInput: Partial<BehaviorInput> = {}

// --- Theme ------------------------------------------------------------------------------------
function resolvedTheme(): Theme {
  return themeChoice === "system" ? (darkScheme.matches ? "dark" : "light") : themeChoice
}

function applyTheme(): void {
  const theme = resolvedTheme()
  if (themeChoice === "system") delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = themeChoice
  stage.setTheme(theme)
  const strings = STRINGS[language]
  themeToggle.setAttribute("aria-label", theme === "dark" ? strings.themeLight : strings.themeDark)
  themeToggle.dataset.theme = theme
}
darkScheme.addEventListener("change", applyTheme)

themeToggle.addEventListener("click", () => {
  const next: Theme = resolvedTheme() === "dark" ? "light" : "dark"
  // Back to "system" when the choice matches it, so OS changes apply again.
  themeChoice = next === (darkScheme.matches ? "dark" : "light") ? "system" : next
  saveTheme(themeChoice)
  applyTheme()
})

// --- Pointer: the character looks where the visitor's attention is ---------------------------
let pointer: [number, number] | null = null
let pointerAt = -Infinity
window.addEventListener("pointermove", (event) => {
  const rect = stage.canvas.getBoundingClientRect()
  // Relative to the head on screen, so gaze converges on the cursor.
  const x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  const y = -(((event.clientY - rect.top) / rect.height) * 2 - 1) - 0.1
  pointer = [Math.max(-1, Math.min(1, x * 1.4)), Math.max(-1, Math.min(1, y * 1.4))]
  pointerAt = performance.now()
})
document.addEventListener("pointerleave", () => (pointerAt = -Infinity))

// Poking the character makes it giggle.
let lastPoke = 0
stage.canvas.addEventListener("pointerdown", (event) => {
  if (!stage.hits(event.clientX, event.clientY)) return
  const now = performance.now()
  if (now - lastPoke < 700) return
  lastPoke = now
  behavior.cue("giggle")
})
stage.canvas.addEventListener("pointermove", (event) => {
  stage.canvas.style.cursor = stage.hits(event.clientX, event.clientY) ? "pointer" : ""
})

// --- UI ---------------------------------------------------------------------------------------
function render(): void {
  const strings = STRINGS[language]
  document.documentElement.lang = language
  document.title = strings.title
  nameLabel.textContent = strings.name
  const status = conversation?.status ?? "idle"
  app.dataset.status = status
  const live = status === "live" || status === "connecting"
  callLabel.textContent = live ? strings.end : strings.start
  callButton.setAttribute("aria-label", live ? strings.end : strings.start)
  muteButton.hidden = status !== "live"
  muteButton.setAttribute("aria-label", muted ? strings.unmute : strings.mute)
  muteButton.setAttribute("aria-pressed", String(muted))
  hint.textContent = strings.hint
  captionsToggle.setAttribute("aria-label", captionsOn ? strings.captionsOff : strings.captionsOn)
  captionsToggle.setAttribute("aria-pressed", String(captionsOn))
  languageGroup.setAttribute("aria-label", strings.language)
  for (const button of languageGroup.querySelectorAll<HTMLButtonElement>("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.lang === language))
    // The session's language is fixed once it starts.
    button.disabled = live
  }
  if (greeting) {
    captionUser.textContent = ""
    captionAssistant.textContent = strings.greeting
  }
  applyTheme()
  renderStatus()
  renderCaptions()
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
  statusPill.toggleAttribute("data-error", error)
}

function renderCaptions(): void {
  const empty = !captionUser.textContent && !captionAssistant.textContent
  captions.toggleAttribute("data-empty", empty || !captionsOn)
}

function startConversation(): void {
  lastError = undefined
  notice = null
  muted = false
  greeting = false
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
        renderCaptions()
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
  captionsOn = !captionsOn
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

// Keep the character framed between the top bar and the dock.
const layoutObserver = new ResizeObserver(() => {
  const dock = $("dock").getBoundingClientRect()
  const top = topbar.getBoundingClientRect().bottom
  const bottom = window.innerHeight - Math.min(dock.top, captions.getBoundingClientRect().top - 12)
  stage.setInsets(Math.round(top), Math.round(bottom))
})
layoutObserver.observe(overlay)
layoutObserver.observe(topbar)

// --- Render loop ------------------------------------------------------------------------------
let last = performance.now()
const startedAt = last
let greeted = false
function frame(now: number): void {
  const dt = (now - last) / 1000
  last = now
  const state = conversation?.state ?? "idle"
  if (app.dataset.state !== state) app.dataset.state = state
  if (!greeted && now - startedAt > 900) {
    greeted = true
    behavior.cue("wave")
  }
  const micLevel = conversation?.status === "live" && !muted ? conversation.micLevel : 0
  app.style.setProperty("--level-scale", micLevel.toFixed(3))
  const pose = behavior.update(dt, {
    state,
    mouth: conversation?.mouth() ?? REST_MOUTH,
    micLevel,
    pointer: now - pointerAt < 2500 ? pointer : null,
    reducedMotion: reducedMotion.matches,
    ...devInput,
  })
  stage.character.apply(pose.face, pose.body, now / 1000)
  stage.render(now / 1000)
  renderStatus()
  requestAnimationFrame(frame)
}

render()
requestAnimationFrame(frame)

// Debug handle for local tuning: window.__character.behavior.setEmotion("laughing").
// __character.shot("loving", { fov: 9 }) renders one still frame, even in a hidden tab.
if (import.meta.env.DEV) {
  const shot = (emotion?: Parameters<typeof behavior.setEmotion>[0], options: { fov?: number; y?: number; seconds?: number; state?: Parameters<typeof behavior.update>[1]["state"] } = {}) => {
    if (emotion) behavior.setEmotion(emotion, 60)
    let pose = behavior.update(0, { state: options.state ?? "idle", mouth: REST_MOUTH, micLevel: 0, pointer: null, reducedMotion: false })
    for (let i = 0; i < (options.seconds ?? 2) * 60; i++) {
      pose = behavior.update(1 / 60, { state: options.state ?? "idle", mouth: REST_MOUTH, micLevel: 0, pointer: null, reducedMotion: false })
    }
    stage.camera.fov = options.fov ?? 26
    ;(stage as unknown as { resize(): void }).resize()
    if (options.y !== undefined) {
      stage.camera.position.set(0, options.y + 0.1, stage.camera.position.z)
      stage.camera.lookAt(0, options.y, 0)
    }
    stage.character.apply(pose.face, pose.body, performance.now() / 1000)
    stage.render(performance.now() / 1000)
  }
  Object.assign(window, { __character: { behavior, stage, shot, input: devInput, get conversation() { return conversation } } })
}
