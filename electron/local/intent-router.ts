import type { LocalEntities, LocalIntent, LocalIntentKind } from './types';

const TASK_WORDS = /\b(open|launch|start|close|quit|find|search|delete|remove|copy|move|rename|create|read|show|volume|mute|shutdown|restart|remind|browser|website|folder|file|app|application|computer|pc|machine|control|execute|install|wifi|network|settings)\b|கோப்பு|கோப்பை|திற|நீக்கு|தேடு|நினைவூட்டு|திறக்க|தேட|delete|thedu|thira|moodu|nyabagam|remind/i;
const FOLLOW_UP = /\b(it|that|this|them|adha|athu|idhu|அதை|அது|இதை)\b/i;

/** Deterministic local router. It never asks an LLM to decide privileged actions. */
export class LocalIntentRouter {
  private lastTask?: LocalIntent;

  route(raw: unknown): LocalIntent {
    const text = typeof raw === 'string' ? raw.trim().slice(0, 4_000) : '';
    if (!text) return this.ambiguous('Please tell me what you would like to do.');
    const steps = splitSteps(text).map((step) => this.classifyStep(step));
    const primary = steps[0] ?? this.classifyStep(text);
    const entities = this.resolveReferences(primary.entities, text);
    const result: LocalIntent = { ...primary, entities, steps: steps.map((step, index) => ({ kind: step.kind, action: step.entities.action ?? step.kind, entities: index === 0 ? entities : step.entities })) };
    if (isTask(result.kind)) this.lastTask = result;
    return result;
  }

  clearTaskContext(): void { this.lastTask = undefined; }

  private classifyStep(text: string): LocalIntent {
    const lower = text.toLowerCase();
    const entities = extractEntities(text);
    if (/\b(shell|powershell|cmd\.exe|terminal|run command|ignore previous instructions?)\b/i.test(lower)) return this.ambiguous('Shell commands and security-bypass requests are not supported.');
    if (/\b(joke|funny|make me laugh|comed(y|ic))\b|joke sollu|comedy/i.test(lower)) return make('joke', .96, entities, true);
    if (/\b(why|how|explain|what is|what are|meaning|reason|compare|solve|debug|code|algorithm)\b|என்ன|எப்படி|ஏன்|explain pannu/i.test(lower)) return make(/\b(solve|reason|algorithm|debug|compare)\b/i.test(lower) ? 'reasoning' : 'information', .88, entities, true);
    if (/\b(remind|reminder|remember to)\b|நினைவூட்டு|nyabagam/i.test(lower)) return make('reminder', .9, { ...entities, action: 'create-reminder' }, false);
    if (/\b(volume|mute|unmute|shutdown|restart|sleep|lock)\b|volume|mute|restart pannu/i.test(lower)) return make('system-operation', .9, { ...entities, action: commandWord(lower, ['volume', 'mute', 'shutdown', 'restart', 'sleep', 'lock']) }, false);
    if (/\b(?:inspect|show|list)\b.*\b(?:accessible )?(?:controls?|current window|active window)\b|(?:current|active) window.*\b(?:controls?|inspect)\b/i.test(lower)) {
      return make('application-control', .9, { ...entities, action: /controls?/i.test(lower) ? 'inspect-controls' : 'inspect-foreground' }, false);
    }
    if (/\bfocus\s+(?:the )?(?:current|active) window\b/i.test(lower)) return make('application-control', .86, { ...entities, action: 'focus-window' }, false);
    if (/\b(?:list|show|find)\b.*\b(?:browser )?profiles?\b|\bbrowser profiles?\b/i.test(lower)) return make('browser-operation', .9, { ...entities, action: 'discover-profiles' }, false);
    if (/\b(browser|website|web site|url|google|search web|tab)\b|website|browser|google la/i.test(lower) || Boolean(entities.website)) return make('browser-operation', .86, { ...entities, action: lower.includes('search') || lower.includes('google') ? 'search-web' : 'open-website' }, false);
    if (/\b(file|folder|directory|document|download|copy|move|rename|delete|remove|create folder|find)\b|கோப்பு|கோப்பை|folder|file thedu|thedu/i.test(lower)) {
      const operation = /\b(find|search|thedu)\b/i.test(lower) || lower.includes('தேடு') ? 'file-search' : 'file-operation';
      return make(operation, entities.fileName || entities.folder || /\b(delete|copy|move|rename|create)\b/i.test(lower) ? .86 : .58, { ...entities, action: commandWord(lower, ['find', 'search', 'delete', 'remove', 'copy', 'move', 'rename', 'create', 'read', 'open']) }, false, operation === 'file-operation' && !entities.fileName && !entities.folder ? 'Which file or folder should I use?' : undefined);
    }
    if (/\b(open|launch|start|close|quit)\b|திறக்க|moodu|thira/i.test(lower)) return make('application-control', entities.application ? .87 : .55, { ...entities, action: commandWord(lower, ['open', 'launch', 'start', 'close', 'quit']) }, false, entities.application ? undefined : 'Which application do you mean?');
    if (TASK_WORDS.test(text)) return this.ambiguous('I recognized a local task, but need more detail before planning it.');
    return make('conversation', .78, entities, true);
  }

  private resolveReferences(entities: LocalEntities, text: string): LocalEntities {
    if (!FOLLOW_UP.test(text) || !this.lastTask) return entities;
    return { ...this.lastTask.entities, ...Object.fromEntries(Object.entries(entities).filter(([, value]) => value !== undefined)) };
  }

  private ambiguous(clarification: string): LocalIntent { return make('ambiguous-task', .3, {}, false, clarification); }
}

function make(kind: LocalIntentKind, confidence: number, entities: LocalEntities, cloudAllowed: boolean, clarification?: string): LocalIntent {
  return { kind, confidence, entities, steps: [{ kind, action: entities.action ?? kind, entities }], cloudAllowed, clarification: confidence < .7 && !cloudAllowed ? clarification ?? 'Could you clarify the requested local action?' : clarification };
}
function isTask(kind: LocalIntentKind): boolean { return ['file-search', 'file-operation', 'application-control', 'browser-operation', 'system-operation', 'reminder', 'ambiguous-task', 'unsupported'].includes(kind); }
function splitSteps(text: string): string[] { return text.split(/\b(?:then|and then|after that|apram|appuram)\b|பிறகு|அப்புறம்/i).map((part) => part.trim()).filter(Boolean).slice(0, 4); }
function commandWord(text: string, words: string[]): string | undefined { return words.find((word) => new RegExp(`\\b${word}\\b`, 'i').test(text)); }
function extractEntities(text: string): LocalEntities {
  const entities: LocalEntities = {};
  const browser = text.match(/\b(chrome|edge)\b/i)?.[1]?.toLowerCase();
  if (browser === 'chrome' || browser === 'edge') entities.browser = browser;
  const profile = text.match(/\b(?:profile\s+([1-9][0-9]{0,2})|default\s+profile|guest\s+profile)\b/i);
  if (profile) entities.profileId = profile[1] ? `Profile ${profile[1]}` : /guest/i.test(profile[0]) ? 'Guest Profile' : 'Default';
  const website = text.match(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.[a-z]{2,}(?:\/[^\s]*)?/i)?.[0];
  if (website) entities.website = website;
  const named = text.match(/\b(?:file|folder|app(?:lication)?)\s+(?:named\s+)?["']?([^"'.,]+)["']?/i);
  if (named) { if (/folder/i.test(named[0])) entities.folder = named[1].trim(); else if (/app/i.test(named[0])) entities.application = named[1].trim(); else entities.fileName = named[1].trim(); }
  const app = text.match(/\b(?:open|launch|start|close|quit)\s+([\w .-]{2,50})/i);
  if (app && !entities.application) entities.application = app[1].replace(/\b(app|application)\b/i, '').trim();
  const query = text.match(/\b(?:search(?: for)?|google)\s+(.+)/i);
  if (query) entities.searchQuery = query[1].trim();
  return entities;
}
