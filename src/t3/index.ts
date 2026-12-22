/** Everything this extension knows about T3 Code. Nothing in this folder may import Raycast. */
export { parsePairingInput, readPastedLink, transportOf } from "./address";
export { visibleText } from "./approval";
export type { Approval, ApprovalOption, Decision } from "./approval";
export {
  prepareReply,
  T3Client,
  type AnswerOutcome,
  type ClientState,
  type Outcome,
  type Reply,
  type ReplyMode,
} from "./client";
export {
  lastAgentText,
  responseTo,
  type AgentResponse,
  type Anchor,
  type Conversation,
  type ResponseStatus,
} from "./conversation";
export { T3Error, toT3Error } from "./errors";
export {
  buildAnswers,
  emptyDraft,
  sameAnswers,
  type AnswerDraft,
  type Answers,
  type Question,
  type QuestionRequest,
} from "./question";
export { CLIENT_LABEL, decodePairing, pair, pairCommand, type Pairing } from "./session";
export type { RequestRef, ThreadRow, ThreadSection, ThreadStatus } from "./threads";
