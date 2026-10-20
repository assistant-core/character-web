/** Assistant Core public voice protocol (`/v1/voice`), client side. */

export interface VoiceSessionGrant {
  id: string
  model: string
  token: string
  expires_at: string
  websocket_url: string
}

export type Emotion =
  | "neutral"
  | "happy"
  | "laughing"
  | "loving"
  | "kissy"
  | "winking"
  | "cool"
  | "confident"
  | "relaxed"
  | "delicious"
  | "silly"
  | "thinking"
  | "sleepy"
  | "embarrassed"
  | "confused"
  | "surprised"
  | "shocked"
  | "sad"
  | "crying"
  | "angry"

export type ServerEvent = { sequence: number } & (
  | { type: "session.created"; session_id: string; conversation_id?: string }
  | { type: "conversation.created"; conversation_id: string }
  | { type: "input_audio.speech_started" }
  | { type: "input_audio.speech_stopped" }
  | { type: "transcript.delta"; delta: string }
  | { type: "transcript.completed"; transcript: string }
  | { type: "response.emotion"; emotion: Emotion; emoji: string }
  | { type: "response.text.delta"; delta: string }
  | { type: "output_audio.started"; response_id?: string }
  | { type: "output_audio.sentence_start"; text: string; display_text?: string }
  | { type: "output_audio.stopped" }
  | { type: "response.tool_call.started"; call_id: string; name: string }
  | { type: "response.tool_call.completed"; call_id: string; name: string }
  | {
      type: "response.completed"
      status: "completed" | "cancelled" | "incomplete" | "failed"
      message_id?: string
      text?: string
    }
  | { type: "response.metrics"; [metric: string]: unknown }
  | { type: "error"; error: { code: string; message: string; retryable: boolean } }
  | { type: "pong" }
)

export type ServerEventOf<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>
