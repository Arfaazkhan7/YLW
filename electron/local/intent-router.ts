import type { LocalEntities, LocalIntent, LocalIntentKind } from './types';

const TASK_WORDS = /\b(open|launch|start|close|quit|switch|windows|find|search|delete|remove|copy|move|rename|create|read|show|volume|mute|shutdown|restart|remind|browser|website|folder|file|app|application|computer|pc|machine|control|execute|install|wifi|network|settings)\b|கோப்பு|கோப்பை|திற|நீக்கு|தேடு|நினைவூட்டு|திறக்க|தேட|delete|thedu|thira|moodu|nyabagam|remind/i;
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
    if (/^(?:ylw[, ]*)?(?:please\s+)?(?:remember that|forget memory|what do you remember|list memories|show memories)\b/i.test(text)) {
      return this.ambiguous('Private memory commands are handled locally. Open AI settings to review saved items.');
    }
    if (/^(?:ylw[, ]*)?(?:please\s+)?(?:what(?:'s| is) playing|(?:show|check|current) media(?: status| session)?|(?:play|resume|pause|toggle) (?:the )?(?:media|music|playback))\??$/i.test(text)) {
      const action = /\b(pause)\b/i.test(text) ? 'media-pause'
        : /\b(play|resume)\b/i.test(text) && !/\bplaying\b/i.test(text) ? 'media-play'
          : /\btoggle\b/i.test(text) ? 'media-toggle' : 'media-current';
      return make('system-operation', .95, { action }, false);
    }
    if (/\byoutube\b/i.test(text)) {
      if (/\bwhat(?:'s| is) playing\b/i.test(text)) return make('system-operation', .9, { action: 'media-current' }, false);
      const latest = text.match(/\b(?:play|watch|find|open)\s+(?:the\s+)?latest\s+(?:video|song)\s+(?:from|by|of)\s+(.+?)(?:\s+on\s+youtube)?(?:\s+in\s+(?:chrome|edge))?\s*$/i);
      if (latest) return make('browser-operation', .9, { ...entities, action: 'youtube-latest', channelName: latest[1].replace(/^channel\s+/i, '').trim() }, false);
      const search = text.match(/\b(?:search|find)\s+(?:on\s+)?youtube\s+(?:for\s+)?(.+?)(?:\s+in\s+(?:chrome|edge))?\s*$/i)
        ?? text.match(/\b(?:search|find)\s+(.+?)\s+on\s+youtube(?:\s+in\s+(?:chrome|edge))?\s*$/i);
      if (search) return make('browser-operation', .9, { ...entities, action: 'youtube-search', searchQuery: search[1].trim() }, false);
      const video = text.match(/\b(?:play|watch|open)\s+(.+?)\s+on\s+youtube(?:\s+in\s+(?:chrome|edge))?\s*$/i);
      if (video) return make('browser-operation', .87, { ...entities, action: 'youtube-play-video', videoTitle: video[1].trim() }, false);
    }
    if (/\bwhat\s+(?:are\s+)?(?:the\s+)?(?:open\s+|running\s+|visible\s+)?windows\b|\bwhat windows are open\b/i.test(text)) {
      return make('application-control', .9, { action: 'list-windows' }, false);
    }
    if (/\b(shell|powershell|cmd\.exe|terminal|run command|ignore previous instructions?)\b/i.test(lower)) return this.ambiguous('Shell commands and security-bypass requests are not supported.');
    if (/\b(joke|funny|make me laugh|comed(y|ic))\b|joke sollu|comedy/i.test(lower)) return make('joke', .96, entities, true);
    if (/\b(why|how|explain|what is|what are|meaning|reason|compare|solve|debug|code|algorithm)\b|என்ன|எப்படி|ஏன்|explain pannu/i.test(lower)) return make(/\b(solve|reason|algorithm|debug|compare)\b/i.test(lower) ? 'reasoning' : 'information', .88, entities, true);
    if (/\b(remind|reminder|reminders|remember to)\b|நினைவூட்டு|nyabagam/i.test(lower)) {
      if (/\b(list|show|what are)\b.*\breminders\b/i.test(lower)) return make('reminder', .9, { action: 'list-reminders' }, false);
      const reminderId = text.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i)?.[0];
      if (/\b(cancel|remove|delete)\b/i.test(lower)) return make('reminder', reminderId ? .9 : .5, { action: 'cancel-reminder', reminderId }, false, reminderId ? undefined : 'Which reminder ID should I cancel? List reminders to see their IDs.');
      const parsed = parseReminder(text);
      const editing = /\b(edit|change|reschedule)\b/i.test(lower);
      return make('reminder', parsed && (!editing || reminderId) ? .9 : .5, { action: editing ? 'edit-reminder' : 'create-reminder', reminderId, ...parsed }, false, parsed ? editing ? 'Which reminder ID should I edit?' : undefined : 'Please include the reminder and a time, such as “remind me to study after 30 minutes”.');
    }
    if (/\b(volume|mute|unmute|shutdown|restart|sleep|lock)\b|volume|mute|restart pannu/i.test(lower)) return make('system-operation', .9, { ...entities, action: commandWord(lower, ['volume', 'mute', 'shutdown', 'restart', 'sleep', 'lock']) }, false);
    if (/\b(?:inspect|show|list)\b.*\b(?:accessible )?(?:controls?|current window|active window)\b|(?:current|active) window.*\b(?:controls?|inspect)\b/i.test(lower)) {
      return make('application-control', .9, { ...entities, action: /controls?/i.test(lower) ? 'inspect-controls' : 'inspect-foreground' }, false);
    }
    if (/\bfocus\s+(?:the )?(?:current|active) window\b/i.test(lower)) return make('application-control', .86, { ...entities, action: 'focus-window' }, false);
    if (/\b(minimize|maximize|restore)\s+(?:the\s+)?(?:current|active)\s+window\b/i.test(lower)) return make('application-control', .88, { ...entities, action: lower.match(/\b(minimize|maximize|restore)\b/)?.[0] }, false);
    if (/\b(?:tabs?|new tab)\b/i.test(lower)) {
      const action = /\b(?:list|show)\b/i.test(lower) ? 'list-tabs'
        : /\b(?:close)\b/i.test(lower) ? 'close-tab'
          : /\b(?:switch|select)\b/i.test(lower) ? 'select-tab'
            : /\b(?:new|open)\b/i.test(lower) ? 'new-tab' : undefined;
      if (action) return make('browser-operation', entities.browser && (!['close-tab', 'select-tab'].includes(action) || entities.tabTitlePrefix) ? .9 : .5, { ...entities, action }, false, !entities.browser ? 'Which browser: Chrome or Edge?' : 'Which tab title should I use?');
    }
    if (/\b(?:navigate|go to)\b/i.test(lower) && entities.website) return make('browser-operation', entities.browser ? .9 : .5, { ...entities, action: 'navigate' }, false, 'Which browser: Chrome or Edge?');
    if (/\b(?:list|show)\s+(?:open\s+|running\s+|visible\s+)?windows\b/i.test(lower)) return make('application-control', .9, { action: 'list-windows' }, false);
    if (/\b(?:switch to|focus)\s+(?:the\s+)?(?:app\s+|application\s+)?[\w .-]{2,50}/i.test(lower) && entities.application) return make('application-control', .87, { ...entities, action: 'switch' }, false);
    if (/\b(?:list|show|find)\b.*\b(?:browser )?profiles?\b|\bbrowser profiles?\b/i.test(lower)) return make('browser-operation', .9, { ...entities, action: 'discover-profiles' }, false);
    if (/\b(browser|website|web site|url|google|search web|tab)\b|website|browser|google la/i.test(lower) || (Boolean(entities.website) && !/\b(file|folder|directory)\b/.test(lower))) return make('browser-operation', .86, { ...entities, action: lower.includes('search') || lower.includes('google') ? 'search-web' : 'open-website' }, false);
    if (/\b(file|folder|directory|document|download|copy|move|rename|delete|remove|create folder|find)\b|கோப்பு|கோப்பை|folder|file thedu|thedu/i.test(lower)) {
      const operation = /\b(find|search|thedu)\b/i.test(lower) || lower.includes('தேடு') ? 'file-search' : 'file-operation';
      const word = commandWord(lower, ['find', 'search', 'delete', 'remove', 'copy', 'move', 'rename', 'create', 'read', 'open']);
      const action = word === 'create' && /\bfolder\b/i.test(lower) ? 'create-folder' : word === 'remove' ? 'delete' : word;
      return make(operation, entities.fileName || entities.folder || /\b(delete|copy|move|rename|create)\b/i.test(lower) ? .86 : .58, { ...entities, action }, false, operation === 'file-operation' && !entities.fileName && !entities.folder ? 'Which file or folder should I use?' : undefined);
    }
    if (/\b(open|launch|start|close|quit|switch)\b|திறக்க|moodu|thira/i.test(lower)) return make('application-control', entities.application ? .87 : .55, { ...entities, action: commandWord(lower, ['open', 'launch', 'start', 'close', 'quit', 'switch']) }, false, entities.application ? undefined : 'Which application do you mean?');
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
  const quotedPaths = [...text.matchAll(/["']([A-Za-z]:[\\/][^"']+)["']/g)].map((match) => match[1]);
  if (quotedPaths[0]) {
    entities.fileName = quotedPaths[0]; entities.folder = quotedPaths[0];
    if (quotedPaths[1]) { entities.source = quotedPaths[0]; entities.destination = quotedPaths[1]; }
  }
  const browser = text.match(/\b(chrome|edge)\b/i)?.[1]?.toLowerCase();
  if (browser === 'chrome' || browser === 'edge') entities.browser = browser;
  const profile = text.match(/\b(?:profile\s+([1-9][0-9]{0,2})|default\s+profile|guest\s+profile)\b/i);
  if (profile) entities.profileId = profile[1] ? `Profile ${profile[1]}` : /guest/i.test(profile[0]) ? 'Guest Profile' : 'Default';
  const tabTitle = text.match(/\btab\s+(?:named\s+|titled\s+)?["']?([^"']+?)["']?\s*$/i);
  if (tabTitle && !/^(?:in|on|for|new)$/i.test(tabTitle[1].trim())) entities.tabTitlePrefix = tabTitle[1].trim();
  const website = text.match(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.[a-z]{2,}(?:\/[^\s]*)?/i)?.[0];
  if (website) entities.website = website;
  const named = text.match(/\b(?:file|folder|app(?:lication)?)\s+(?:named\s+)?["']?([^"'.,]+)["']?/i);
  if (named && !quotedPaths[0]) { if (/folder/i.test(named[0])) entities.folder = named[1].trim(); else if (/app/i.test(named[0])) entities.application = named[1].trim(); else entities.fileName = named[1].trim(); }
  const app = text.match(/\b(?:open|launch|start|close|quit|switch to|focus)\s+([\w .-]{2,50})/i);
  if (app && !entities.application) entities.application = app[1].replace(/^(?:the\s+)?(?:app(?:lication)?\s+)?/i, '').trim();
  const query = text.match(/\b(?:search(?: for)?|google)\s+(.+)/i);
  if (query) entities.searchQuery = query[1].trim();
  return entities;
}
function parseReminder(text: string): Pick<LocalEntities, 'reminderTitle' | 'reminderDueAt'> | undefined {
  const timing = text.match(/\b(?:after|in)\s+(\d{1,5})\s*(seconds?|minutes?|hours?|days?)\b/i);
  const absolute = text.match(/\bat\s+(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?(?::\d{2})?)\b/i);
  if (!timing && !absolute) return undefined;
  const dueAt = timing ? Date.now() + Number(timing[1]) * ({ second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[timing[2].toLowerCase().replace(/s$/, '') as 'second' | 'minute' | 'hour' | 'day']) : Date.parse(absolute![1]);
  if (!Number.isFinite(dueAt) || dueAt <= Date.now()) return undefined;
  const prefix = text.replace(/^\s*(?:ylw[, ]*)?(?:remind me to|remind me|reminder to|edit reminder\s+[0-9a-f-]+\s+to|remember to)\s*/i, '');
  const title = prefix.replace(timing?.[0] ?? absolute?.[0] ?? '', '').trim().replace(/[.,]+$/, '').trim();
  if (!title || title.length > 240) return undefined;
  return { reminderTitle: title, reminderDueAt: new Date(dueAt).toISOString() };
}
