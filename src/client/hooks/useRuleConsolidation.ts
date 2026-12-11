import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  MAX_CONSOLIDATE_INPUT_RULES,
  MAX_CONSOLIDATE_TOTAL_CHARS,
} from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import type {
  ApplyConsolidationGroupInput,
  ConsolidatePreferenceRulesResult,
} from "../storage/personalizationConsolidation";
import { personalizationStore } from "../storage/personalizationStore";
import type {
  ConsolidatedRuleGroup,
  ConsolidatePreferencesStreamResult,
  ConsolidateRuleInput,
  LLMProvider,
  PreferenceRuleRecord,
} from "../types";
import { useLlmStreamTask } from "./useLlmStreamTask";

/** State and operations of the AI rule consolidation flow. */
export interface ConsolidationController {
  isRunning: boolean;
  reasoning: string;
  groups: readonly ConsolidatedRuleGroup[];
  error: string | null;
  completed: boolean;
  run: (profileId?: string) => void;
  stop: () => void;
  clear: () => void;
  apply: (
    groups: readonly ApplyConsolidationGroupInput[],
  ) => Promise<ConsolidatePreferenceRulesResult>;
}

const NOTHING_CONSOLIDATED: ConsolidatePreferenceRulesResult = {
  created: [],
  removedIds: [],
  skippedGroups: 0,
};
const NO_GROUPS: ConsolidatedRuleGroup[] = [];
const runNothing = () => {};
const applyNothing = async () => NOTHING_CONSOLIDATED;

/**
 * The enabled rules of `profileId` that fit in one request, and the `updated_at` each had, so a
 * proposal for rules edited since is refused. Disabled rules are left out: they are inactive on
 * purpose, and merging them would revive their guidance.
 */
export function packRulesForConsolidation(
  rules: readonly PreferenceRuleRecord[],
  profileId: string,
): { rules: ConsolidateRuleInput[]; snapshot: Map<string, string> } {
  const packed: ConsolidateRuleInput[] = [];
  const snapshot = new Map<string, string>();
  let totalChars = 0;
  for (const item of rules) {
    if (item.profile_id !== profileId || !item.enabled) continue;
    if (packed.length >= MAX_CONSOLIDATE_INPUT_RULES) break;
    if (totalChars + item.rule.length > MAX_CONSOLIDATE_TOTAL_CHARS) continue;
    packed.push({
      id: item.id,
      category: item.category,
      rule: item.rule,
      applies_to: item.applies_to,
      scope: item.scope,
    });
    snapshot.set(item.id, item.updated_at);
    totalChars += item.rule.length;
  }
  return { rules: packed, snapshot };
}

/** `groups` with the `updated_at` each source rule had when it was sent for analysis. */
export function withExpectedUpdatedAt(
  groups: readonly ApplyConsolidationGroupInput[],
  snapshot: ReadonlyMap<string, string>,
): ApplyConsolidationGroupInput[] {
  return groups.map((group) => ({
    ...group,
    expected_updated_at: Object.fromEntries(
      group.source_rule_ids.map((id) => [id, snapshot.get(id) ?? ""]),
    ),
  }));
}

export interface UseRuleConsolidationParams {
  privateMode: boolean;
  activeProvider: LLMProvider | null;
  selectedModel: string;
  preferenceRules: readonly PreferenceRuleRecord[];
  resolveWritableProfileId: (requested?: string) => string;
  reloadRules: () => Promise<void>;
}

/**
 * Merges of a profile's overlapping rules proposed by the model, for the user to review and apply.
 * Private Mode leaves the rules as they are: nothing is proposed or applied.
 */
export function useRuleConsolidation({
  privateMode,
  activeProvider,
  selectedModel,
  preferenceRules,
  resolveWritableProfileId,
  reloadRules,
}: UseRuleConsolidationParams): ConsolidationController {
  const { locale, messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const {
    isRunning,
    reasoning,
    result,
    error,
    run: runTask,
    clear: clearTask,
  } = useLlmStreamTask<ConsolidatePreferencesStreamResult>();
  const snapshotRef = useRef<ReadonlyMap<string, string>>(new Map());

  const clear = useCallback(() => {
    clearTask();
    snapshotRef.current = new Map();
  }, [clearTask]);

  useEffect(() => {
    if (privateMode) {
      clear();
    }
  }, [privateMode, clear]);

  const run = useCallback(
    async (profileId?: string) => {
      if (isRunning || !activeProvider) return;
      const packed = packRulesForConsolidation(
        preferenceRules,
        resolveWritableProfileId(profileId),
      );
      if (packed.rules.length < 2) return;
      snapshotRef.current = packed.snapshot;

      await runTask(
        (onEvent, signal) =>
          api.streamConsolidatePreferences(
            {
              rules: packed.rules,
              provider_id: activeProvider.id,
              model: selectedModel || activeProvider.default_model || "",
              ui_lang: locale,
            },
            onEvent,
            signal,
          ),
        messagesRef.current.personalization.consolidateErrorFallback,
      );
    },
    [
      isRunning,
      activeProvider,
      resolveWritableProfileId,
      preferenceRules,
      selectedModel,
      locale,
      runTask,
    ],
  );

  const apply = useCallback(
    async (
      groups: readonly ApplyConsolidationGroupInput[],
    ): Promise<ConsolidatePreferenceRulesResult> => {
      if (groups.length === 0) return NOTHING_CONSOLIDATED;
      const res = await personalizationStore.consolidatePreferenceRules(
        withExpectedUpdatedAt(groups, snapshotRef.current),
      );
      await reloadRules();
      if (res.created.length > 0) {
        clear();
      }
      return res;
    },
    [reloadRules, clear],
  );

  return useMemo<ConsolidationController>(
    () => ({
      isRunning,
      reasoning,
      groups: result?.groups ?? NO_GROUPS,
      error,
      completed: result !== null,
      run: privateMode ? runNothing : run,
      stop: clear,
      clear,
      apply: privateMode ? applyNothing : apply,
    }),
    [privateMode, isRunning, reasoning, result, error, run, clear, apply],
  );
}
