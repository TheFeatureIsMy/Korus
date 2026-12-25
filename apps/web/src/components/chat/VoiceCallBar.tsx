import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import type {
  EnvironmentId,
  ProjectId,
  ProviderApprovalDecision,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  MicIcon,
  MicOffIcon,
  PhoneCallIcon,
  PhoneOffIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useClientSettings } from "../../hooks/useSettings";
import { usePreparedConnection } from "../../state/session";
import {
  useEnvironmentSpeechInput,
  useVoiceTranscriptionDestination,
} from "../../speech/useEnvironmentSpeechInput";
import {
  formatApprovalPromptForSpeech,
  formatAssistantTextForSpeech,
  parseVoiceApprovalCommand,
} from "../../speech/voiceCall.logic";
import { createVoiceTtsPlayer, type VoiceTtsPlayer } from "../../speech/voiceTtsPlayer";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

interface CompletedAssistantMessage {
  readonly id: string;
  readonly text: string;
}

export function VoiceCallBar({
  environmentId,
  projectId,
  projectName,
  threadId,
  latestCompletedAssistantMessage,
  isWorking,
  activePendingApproval,
  isRespondingToApproval,
  onRespondToApproval,
  onSendVoiceMessage,
  onEndCall,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectName: string | null;
  readonly threadId: ThreadId;
  readonly latestCompletedAssistantMessage: CompletedAssistantMessage | null;
  readonly isWorking: boolean;
  readonly activePendingApproval: ThreadPendingApproval | null;
  readonly isRespondingToApproval: boolean;
  readonly onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => void;
  readonly onSendVoiceMessage: (text: string) => void;
  readonly onEndCall: () => void;
}) {
  const gt = useGT();
  const ttsEngine = useClientSettings((s) => s.voiceTtsEngine);
  const ttsVoice = useClientSettings((s) => s.voiceTtsVoice);
  const ttsRate = useClientSettings((s) => s.voiceTtsRate);
  const defaultAutoSpeak = useClientSettings((s) => s.voiceCallAutoSpeak);
  const handsFree = useClientSettings((s) => s.voiceCallHandsFree);
  const speechLanguage = useClientSettings((s) => s.speechLanguage);

  const destination = useVoiceTranscriptionDestination();
  const speechEnvironmentId = destination.environmentId ?? environmentId;
  const preparedConnection = Option.getOrNull(usePreparedConnection(speechEnvironmentId));

  const [mutedOutput, setMutedOutput] = useState(!defaultAutoSpeak);
  const [speaking, setSpeaking] = useState(false);

  const playerRef = useRef<VoiceTtsPlayer | null>(null);
  const mountedRef = useRef(true);
  const fallbackNotifiedRef = useRef(false);
  const micOptedInRef = useRef(false);
  const lastSpokenMessageIdRef = useRef<string | null>(latestCompletedAssistantMessage?.id ?? null);
  const lastSpokenApprovalIdRef = useRef<RuntimeRequestId | null>(
    activePendingApproval?.requestId ?? null,
  );

  const speech = useEnvironmentSpeechInput({
    environmentId,
    projectId,
    projectName,
    ownerKey: `voice-call:${environmentId}:${threadId}`,
    offerSetup: true,
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: (rawText) => {
      const text = rawText.trim();
      if (!text) return;
      if (activePendingApproval && handsFree) {
        const decision = parseVoiceApprovalCommand(text);
        if (decision) {
          onRespondToApproval(activePendingApproval.requestId, decision);
          toastManager.add({
            type: "info",
            title:
              decision === "accept" ? gt`Approved by voice command` : gt`Declined by voice command`,
          });
          return;
        }
      }
      onSendVoiceMessage(text);
    },
  });

  const getPlayer = () => {
    if (!playerRef.current) {
      playerRef.current = createVoiceTtsPlayer();
    }
    return playerRef.current;
  };

  const speakText = useStableCallback(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || mutedOutput) return;
    if (speech.blocksSubmission && speech.state.phase === "recording") {
      await speech.stop();
    }
    const completed = await getPlayer().speak(trimmed, {
      engine: ttsEngine,
      voice: ttsVoice,
      rate: ttsRate,
      prepared: preparedConnection,
      preferredLanguage: speechLanguage,
      onStateChange: setSpeaking,
      onFallbackToSystem: () => {
        if (fallbackNotifiedRef.current) return;
        fallbackNotifiedRef.current = true;
        toastManager.add({
          type: "info",
          title: gt`OpenAI TTS unavailable; using system voice`,
        });
      },
    });
    if (
      mountedRef.current &&
      completed &&
      handsFree &&
      micOptedInRef.current &&
      speech.available &&
      !speech.blocksSubmission &&
      !isWorking
    ) {
      void speech.start();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks newly completed assistant responses when TTS output is active
  useEffect(() => {
    if (!latestCompletedAssistantMessage) return;
    if (lastSpokenMessageIdRef.current === latestCompletedAssistantMessage.id) return;
    lastSpokenMessageIdRef.current = latestCompletedAssistantMessage.id;
    const spoken = formatAssistantTextForSpeech(latestCompletedAssistantMessage.text);
    if (!spoken) return;
    void speakText(spoken);
  }, [latestCompletedAssistantMessage, speakText]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks newly surfaced approval prompts during an active voice call
  useEffect(() => {
    if (!activePendingApproval) {
      lastSpokenApprovalIdRef.current = null;
      return;
    }
    if (lastSpokenApprovalIdRef.current === activePendingApproval.requestId) return;
    lastSpokenApprovalIdRef.current = activePendingApproval.requestId;
    void speakText(formatApprovalPromptForSpeech(activePendingApproval));
  }, [activePendingApproval, speakText]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tears down audio playback on call exit or unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      playerRef.current?.stop();
    };
  }, []);

  const handleToggleMic = () => {
    if (speech.blocksSubmission) {
      void speech.stop();
      return;
    }
    if (speaking) {
      getPlayer().stop();
    }
    micOptedInRef.current = true;
    void speech.start();
  };

  const handleStopSpeaking = () => {
    getPlayer().stop();
  };

  const handleToggleMute = () => {
    const next = !mutedOutput;
    setMutedOutput(next);
    if (next) {
      getPlayer().stop();
    }
  };

  const statusBadge = (() => {
    if (speech.state.phase === "recording") {
      return { variant: "destructive" as const, label: gt`Listening` };
    }
    if (
      speech.state.phase === "transcribing" ||
      speech.state.phase === "post-processing" ||
      speech.state.phase === "preparing"
    ) {
      return { variant: "info" as const, label: gt`Processing voice` };
    }
    if (speaking) {
      return { variant: "info" as const, label: gt`Speaking` };
    }
    if (activePendingApproval) {
      return { variant: "warning" as const, label: gt`Approval needed` };
    }
    if (isWorking) {
      return { variant: "secondary" as const, label: gt`Thinking` };
    }
    return { variant: "success" as const, label: gt`Call ready` };
  })();

  const isListening = speech.state.phase === "recording";
  const isBusyMic =
    speech.blocksSubmission && speech.state.phase !== "recording" && speech.state.phase !== "idle";

  return (
    <div
      role="region"
      aria-label={gt`Live voice call`}
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-card/85 px-3 py-1.5 backdrop-blur-sm [-webkit-app-region:no-drag]"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
          <PhoneCallIcon className="size-3.5 text-primary" aria-hidden />
          <T>Voice call</T>
        </span>
        <Badge size="sm" variant={statusBadge.variant}>
          {statusBadge.label}
        </Badge>
        <Badge size="sm" variant="outline">
          {ttsEngine === "openai" ? gt`OpenAI TTS` : gt`System voice`}
        </Badge>
        {speech.state.error ? (
          <span className="max-w-xs truncate text-xs text-destructive-foreground">
            {speech.state.error}
          </span>
        ) : activePendingApproval && handsFree ? (
          <span className="hidden text-xs text-muted-foreground sm:inline">
            <T>Say “approve” or “reject”</T>
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {activePendingApproval ? (
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={isRespondingToApproval}
              onClick={() => onRespondToApproval(activePendingApproval.requestId, "accept")}
            >
              <CheckIcon className="size-3" aria-hidden />
              <T>Approve</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={isRespondingToApproval}
              onClick={() => onRespondToApproval(activePendingApproval.requestId, "decline")}
            >
              <XIcon className="size-3" aria-hidden />
              <T>Decline</T>
            </Button>
          </>
        ) : null}

        {speaking ? (
          <Button size="xs" variant="outline" onClick={handleStopSpeaking}>
            <SquareIcon className="size-3" aria-hidden />
            <T>Stop audio</T>
          </Button>
        ) : null}

        <Button
          size="xs"
          variant={isListening ? "destructive" : "default"}
          disabled={isBusyMic}
          onClick={handleToggleMic}
        >
          {isListening ? (
            <>
              <MicOffIcon className="size-3" aria-hidden />
              <T>Send speech</T>
            </>
          ) : (
            <>
              <MicIcon className="size-3" aria-hidden />
              <T>Talk</T>
            </>
          )}
        </Button>

        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={mutedOutput ? gt`Unmute voice output` : gt`Mute voice output`}
              onClick={handleToggleMute}
            />
          }
          label={mutedOutput ? gt`Unmute voice output` : gt`Mute voice output`}
        >
          {mutedOutput ? (
            <VolumeXIcon className="size-3.5" aria-hidden />
          ) : (
            <Volume2Icon className="size-3.5" aria-hidden />
          )}
        </SharedTooltipTrigger>

        <Button
          size="xs"
          variant="ghost-destructive"
          onClick={() => {
            getPlayer().stop();
            if (speech.blocksSubmission) speech.cancel();
            onEndCall();
          }}
        >
          <PhoneOffIcon className="size-3" aria-hidden />
          <T>End call</T>
        </Button>
      </div>
    </div>
  );
}
