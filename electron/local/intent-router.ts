import type { LocalEntities, LocalIntent, LocalIntentKind } from './types';

const TASK_WORDS = /\b(open|launch|start|close|quit|switch|windows|find|search|delete|remove|copy|move|rename|create|read|show|volume|mute|shutdown|restart|remind|browser|website|folder|file|app|application|computer|pc|machine|control|execute|install|wifi|network|settings)\b|கோப்பு|கோப்பை|திற|நீக்கு|தேடு|நினைவூட்டு|திறக்க|தேட|delete|thedu|thira|moodu|nyabagam|remind/i;
const FOLLOW_UP = /\b(it|that|this|them|adha|athu|idhu|அதை|அது|இதை)\b/i;

/** Deterministic local router. It never asks an LLM to decide privileged actions. */
export class LocalIntentRouter {
  private lastTask?: LocalIntent;

  route(raw: unknown): LocalIntent {
    const text = typeof raw === 'string' ? normalizeEnglishComputerIntent(normalizeTanglish(raw.trim().slice(0, 4_000))) : '';
    if (!text) return this.ambiguous('Please tell me what you would like to do.');
    const namedBrowserProfile = text.match(/\bopen\s+(.{1,80}?)\s+profile\s+in\s+(chrome|edge)\s+and\s+(?:open|go to)\s+(?:the\s+)?youtube(?:\.com)?\b/i);
    if (namedBrowserProfile && !/[\\/:]/.test(namedBrowserProfile[1])) {
      return make('browser-operation', .96, { action: 'navigate', browser: namedBrowserProfile[2].toLowerCase() as 'chrome' | 'edge', profileId: namedBrowserProfile[1].trim(), website: 'youtube.com' }, false);
    }
    if (/\bopen\s+chrome\b/i.test(text) && /\b(?:open|go to)\s+(?:youtube|youtube\.com)\b/i.test(text) && !/\b(?:profile|using my)\s+/i.test(text)) {
      const first = make('browser-operation', .95, { action: 'discover-profiles', browser: 'chrome' }, false);
      const next = make('browser-operation', .95, { action: 'open-website', browser: 'chrome', website: 'youtube.com' }, false);
      return { ...first, steps: [{ kind: first.kind, action: 'discover-profiles', entities: first.entities }, { kind: next.kind, action: 'open-website', entities: next.entities }] };
    }
    const stepTexts = splitSteps(text);
    if (stepTexts.length > 6) return make('unsupported', 1, {}, false, 'This request contains more than six separate actions. Please split it into shorter tasks so each requested result can be planned and verified. Nothing was queued.');
    const steps = stepTexts.map((step) => this.classifyStep(step));
    for (let index = 1; index < steps.length; index += 1) {
      if (FOLLOW_UP.test(stepTexts[index]) && hasReferenceAction(stepTexts[index])) steps[index] = resolveSequentialReference(steps[index], steps[index - 1], stepTexts[index]);
    }
    const primary = steps[0] ?? this.classifyStep(text);
    const entities = this.resolveReferences(primary.entities, text);
    const referredKind = FOLLOW_UP.test(text) && hasReferenceAction(text) && this.lastTask && hasTaskTarget(this.lastTask.entities) ? this.lastTask.kind : primary.kind;
    const result: LocalIntent = { ...primary, kind: referredKind, entities, steps: steps.map((step, index) => ({ kind: index === 0 ? referredKind : step.kind, action: (index === 0 ? entities.action : step.entities.action) ?? step.kind, entities: index === 0 ? entities : step.entities })) };
    if (isTask(result.kind)) this.lastTask = result;
    return result;
  }

  clearTaskContext(): void { this.lastTask = undefined; }

  private classifyStep(text: string): LocalIntent {
    const lower = text.toLowerCase();
    const entities = extractEntities(text);
    const windowState = text.match(/\b(maximize|minimize|restore)\s+(?:the\s+)?(.+?)\s*[.!?]*$/i);
    if (windowState) {
      const application = windowState[2]
        .replace(/\s+to\s+(?:its\s+)?(?:normal|default|previous|regular|original)\b[\s\S]*$/i, '')
        .replace(/\s+(?:window|app|application|program)$/i, '')
        .replace(/^(?:the\s+)?/i, '')
        .trim();
      const target = /^(?:window|app|application|program)$/i.test(application) ? undefined : application;
      return make('application-control', .92, { ...entities, ...(target ? { application: target } : {}), action: windowState[1].toLowerCase() }, false);
    }
    const supportedApplication = text.match(/\b(open|launch|start|run|close|quit|switch\s+to|focus)\s+(?:the\s+)?(file\s+explorer|vs\s*code|vscode|calculator|notepad|explorer|chrome|edge|calc)\b/i);
    const applicationIsTabTarget = supportedApplication && /^\s+tabs?\b/i.test(text.slice((supportedApplication.index ?? 0) + supportedApplication[0].length));
    if (supportedApplication && !applicationIsTabTarget) {
      const rawApplication = supportedApplication[2].toLowerCase().replace(/\s+/g, ' ');
      const application = rawApplication === 'calc' ? 'calculator' : rawApplication === 'vs code' ? 'vscode' : rawApplication;
      const verb = supportedApplication[1].toLowerCase().replace(/\s+/g, ' ');
      const action = verb === 'close' || verb === 'quit' ? 'close' : verb === 'switch to' || verb === 'focus' ? 'switch' : 'open';
      return make('application-control', .94, { ...entities, application, action }, false);
    }
    if (/\b(?:extract|unzip|decompress|unpack)\b/i.test(text) && /\.zip\b/i.test(text)) {
      const paths = [...text.matchAll(/["']([A-Za-z]:[\\/][^"']+)["']/g)].map((match) => match[1]);
      const source = paths.find((candidate) => /\.zip$/i.test(candidate));
      const destination = paths.find((candidate) => candidate !== source);
      return make('file-operation', source && destination ? .9 : .5, { ...entities, action: 'extract-archive', source, destination }, false, !source || !destination ? 'Provide the ZIP path and a new destination folder inside an approved YLW directory.' : undefined);
    }
    if (/\b(?:download|save\s+(?:the\s+)?(?:installer|file))\b/i.test(text)) {
      const path = [...text.matchAll(/["']([A-Za-z]:[\\/][^"']+)["']/g)].map((match) => match[1]).at(-1);
      return make('file-operation', entities.downloadUrl && path ? .92 : .48, { ...entities, action: 'download', ...(path ? { fileName: path } : {}) }, false, !entities.downloadUrl ? 'Which HTTPS download link should I use?' : !path ? 'Choose the full destination filename inside an approved YLW folder.' : undefined);
    }
    if (/\b(?:convert|export)\b/i.test(text) && /\.docx\b/i.test(text) && /\.pdf\b/i.test(text)) {
      const paths = [...text.matchAll(/["']([A-Za-z]:[\\/][^"']+\.(?:docx|pdf))["']/gi)].map((match) => match[1]);
      const source = paths.find((value) => /\.docx$/i.test(value));
      const destination = paths.find((value) => /\.pdf$/i.test(value));
      return make('file-operation', source && destination ? .95 : .5, { ...entities, action: 'convert-to-pdf', source, destination, fileName: destination }, false, !source || !destination ? 'Provide both the full source DOCX path and a new destination PDF path in approved folders.' : undefined);
    }
    if (/\b(?:create|make|write|draft|prepare)\b/i.test(text) && /\b(?:word|docx|excel|spreadsheet|xlsx|powerpoint|presentation|pptx|pdf)\b/i.test(text)) {
      const format = /\b(?:excel|spreadsheet|xlsx)\b/i.test(text) ? 'xlsx' : /\b(?:powerpoint|presentation|pptx)\b/i.test(text) ? 'pptx' : /\bpdf\b/i.test(text) ? 'pdf' : 'docx';
      const filePath = [...text.matchAll(/["']([A-Za-z]:[\\/][^"']+)["']/g)].map((match) => match[1]).at(-1);
      const named = text.match(/\b(?:named|titled|called)\s+["']?([^"'\r\n]+?)(?:["']|\s+(?:with|containing|that|about|on|using)\b|$)/i)?.[1]?.trim();
      const content = text.match(/\b(?:containing|with content|body(?: text)?|saying)\s*[:,-]?\s*([\s\S]+)$/i)?.[1]?.replace(/\s+at\s+["'][A-Za-z]:[\\/][^"']+["']\s*$/i, '').trim();
      const title = named || (filePath ? filePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') : undefined) || (format === 'xlsx' ? 'Workbook' : format === 'pptx' ? 'Presentation' : format === 'pdf' ? 'Document' : 'Document');
      const lines = content?.split(/\s*;\s*/).map((line) => line.trim()).filter(Boolean) ?? [];
      const documentFormulas: Array<{ cell: string; formula: string }> = [];
      const rows = format === 'xlsx' && lines.length ? lines.map((line, rowIndex) => line.split(/\s*,\s*/).map((rawCell, columnIndex) => {
        const cell = rawCell.trim();
        if (/^=[A-Z0-9_$()+*/.,:-]+$/i.test(cell)) { documentFormulas.push({ cell: `${spreadsheetColumn(columnIndex + 1)}${rowIndex + 1}`, formula: cell }); return null; }
        if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(cell)) return Number(cell);
        if (/^(?:true|false)$/i.test(cell)) return cell.toLowerCase() === 'true';
        return cell;
      })) : undefined;
      const clarification = !filePath ? 'Choose the full destination filename inside an approved YLW folder.' : !content && !rows ? 'What title and content or data should the document contain?' : undefined;
      return make('file-operation', clarification ? .55 : .9, { ...entities, action: 'create-document', fileName: filePath, documentTitle: title, documentContent: content, documentFormat: format, documentRows: rows, documentFormulas }, false, clarification);
    }
    if (/^(?:ylw[, ]*)?(?:please\s+)?(?:remember that|forget memory|what do you remember|list memories|show memories)\b/i.test(text)) {
      return this.ambiguous('Private memory commands are handled locally. Open AI settings to review saved items.');
    }
    if (/^(?:ylw[, ]*)?(?:please\s+)?(?:what(?:'s| is) playing(?: right now| currently)?|(?:show|check|current) media(?: status| session)?|(?:play|resume|pause|toggle) (?:the )?(?:media|music|playback))\??$/i.test(text)) {
      const action = /\b(pause)\b/i.test(text) ? 'media-pause'
        : /\b(play|resume)\b/i.test(text) && !/\bplaying\b/i.test(text) ? 'media-play'
          : /\btoggle\b/i.test(text) ? 'media-toggle' : 'media-current';
      return make('system-operation', .95, { action }, false);
    }
    if (/\b(?:show|display|report|list)\b.*\b(?:system|computer)\s+(?:information|details|specs?)\b|\bwhat\s+(?:are|is)\s+(?:my|the)\s+(?:system|computer)\s+specs?\b/i.test(text)) {
      return make('system-operation', .9, { action: 'system-info' }, false);
    }
    if (/\b(?:youtube|yeah\s+tube|you\s+tube)\b/i.test(text)) {
      if (/\bwhat(?:'s| is) playing\b/i.test(text)) return make('system-operation', .9, { action: 'media-current' }, false);
      const openYoutube = text.match(/\b(?:open|launch|go to)\s+(?:the\s+)?youtube(?:\.com)?\b(?:\s+in\s+(chrome|edge))?/i);
      if (openYoutube) return make('browser-operation', .92, { ...entities, action: 'navigate', browser: openYoutube[1]?.toLowerCase() === 'edge' ? 'edge' : entities.browser ?? 'chrome', website: 'youtube.com' }, false);
      const latest = text.match(/\b(?:play|watch|find|open)\s+(?:the\s+)?latest\s+(?:video|song)\s+(?:from|by|of)\s+(.+?)(?:\s+on\s+youtube)?(?:\s+in\s+(?:chrome|edge))?\s*$/i);
      if (latest) return make('browser-operation', .9, { ...entities, action: 'youtube-latest', channelName: latest[1].replace(/^channel\s+/i, '').trim() }, false);
      const search = text.match(/\b(?:search|find)\s+(?:on\s+)?youtube\s+(?:for\s+)?(.+?)(?:\s+in\s+(?:chrome|edge))?\s*$/i)
        ?? text.match(/\b(?:search|find)\s+(.+?)\s+on\s+youtube(?:\s+in\s+(?:chrome|edge))?\s*$/i);
      if (search) return make('browser-operation', .9, { ...entities, action: 'youtube-search', searchQuery: search[1].trim() }, false);
      const genericSearch = text.match(/\b(?:search|find)\s+(?:for\s+)?(.+?)(?:\s+on\s+(?:youtube|yeah\s+tube|you\s+tube))?(?:\s+in\s+(chrome|edge))?\s*$/i);
      if (genericSearch) return make('browser-operation', .9, { ...entities, action: 'youtube-search', searchQuery: genericSearch[1].trim() }, false);
      if (/\b(?:play|watch)\s+(?:the\s+)?(?:latest|first|top)\s+(?:video|result)\b/i.test(text)) return make('browser-operation', .88, { ...entities, action: 'youtube-play-first' }, false);
      const video = text.match(/\b(?:play|watch|open)\s+(.+?)\s+on\s+youtube(?:\s+in\s+(?:chrome|edge))?\s*$/i);
      if (video) return make('browser-operation', .87, { ...entities, action: 'youtube-play-video', videoTitle: video[1].trim() }, false);
    }
    if (/\bwhat\s+(?:are\s+)?(?:the\s+)?(?:open\s+|running\s+|visible\s+)?windows\b|\bwhat windows are open\b/i.test(text)) {
      return make('application-control', .9, { action: 'list-windows' }, false);
    }
    if (/\b(?:what(?:'s| is)?\s+)?(?:on|in)\s+(?:my\s+)?screen\b/i.test(lower)) {
      return make('application-control', .92, { ...entities, action: 'capture-screen' }, false);
    }
    if (/\b(?:take|capture)\s+(?:a\s+)?(?:screen\s?shot|screenshot)\b|\b(?:look at|read|inspect)\s+(?:the\s+)?screen\b|\b(?:read|transcribe|extract|quote)\b.*\b(?:text|words?)\b.*\b(?:visible|shown|current|screen|display)\b/i.test(lower)) return make('application-control', .9, { ...entities, action: 'capture-screen' }, false);
    if (/\bwhat\s+(?:app|application|window)\s+(?:is\s+)?(?:(?:currently|now)\s+)?(?:in\s+the\s+foreground|open|active|showing)\b|\bwhat\s+(?:app|window)\s+(?:is\s+)?(?:open|active|showing)\b/i.test(lower)) {
      return make('application-control', .92, { ...entities, action: 'inspect-foreground' }, false);
    }
    if (/\b(?:play|watch)\s+(?:the\s+)?(?:latest|first|top)\s+(?:video|result)\b/i.test(text)) {
      return make('browser-operation', .82, { ...entities, action: 'youtube-play-first', browser: entities.browser ?? 'chrome' }, false);
    }
    const project = text.match(/\b(?:open|launch)\s+(?:my\s+|the\s+)?(.{0,80}?)\s+project\s+(?:in|with)\s+(?:vs\s*code|vscode)\b/i);
    if (project) return make('file-operation', .94, { action: 'open-project', fileName: project[1].trim() }, false);
    if (/\b(?:list|show|find|discover)\b.*\b(?:installed\s+)?applications?\b|\binstalled apps\b/i.test(text)) return make('application-control', .9, { action: 'discover-applications' }, false);
    if (/\b(shell|powershell|cmd\.exe|terminal|run command|ignore previous instructions?)\b/i.test(lower)) return this.ambiguous('Shell commands and security-bypass requests are not supported.');
    if (/\b(joke|funny|make me laugh|comed(y|ic))\b|joke sollu|comedy/i.test(lower)) return make('joke', .96, entities, true);
    if (/\b(why|how|explain|what is|what are|meaning|reason|compare|solve|debug|code|algorithm)\b|என்ன|எப்படி|ஏன்|explain pannu/i.test(lower)) return make(/\b(solve|reason|algorithm|debug|compare)\b/i.test(lower) ? 'reasoning' : 'information', .88, entities, true);
    if (/\b(remind|reminder|reminders|remember to)\b|நினைவூட்டு|nyabagam/i.test(lower)) {
      if (/\b(list|show|what are)\b.*\breminders\b/i.test(lower)) return make('reminder', .9, { action: 'list-reminders' }, false);
      const reminderId = text.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i)?.[0];
      if (/\b(cancel|remove|delete)\b/i.test(lower)) {
        const named = text.match(/\b(?:cancel|remove|delete)\s+(?:my\s+)?(.+?)\s+reminders?\b/i)?.[1]?.trim();
        const reminderQuery = named && !/^(?:the|my)$/i.test(named) ? named.replace(/^(?:the|my)\s+/i, '') : undefined;
        return make('reminder', reminderId || reminderQuery ? .9 : .5, { action: 'cancel-reminder', reminderId, reminderQuery }, false, reminderId || reminderQuery ? undefined : 'Which reminder should I cancel? Say its title, or ask me to show reminders.');
      }
      const parsed = parseReminder(text);
      const editing = /\b(edit|change|reschedule)\b/i.test(lower);
      return make('reminder', parsed && (!editing || reminderId) ? .9 : .5, { action: editing ? 'edit-reminder' : 'create-reminder', reminderId, ...parsed }, false, parsed ? editing ? 'Which reminder ID should I edit?' : undefined : 'Please include the reminder and a time, such as “remind me to study after 30 minutes”.');
    }
    const settingsRequest = lower.match(/\b(?:open|show|go to)\s+(?:the\s+)?([a-z -]{2,32}?)\s+settings\b/i);
    if (settingsRequest) {
      const pageName = settingsRequest[1].trim().replace(/\s+/g, ' ').replace(/^windows\s+/i, '');
      const settingsPages: Record<string, NonNullable<LocalEntities['settingsPage']>> = { system: 'system', about: 'system', display: 'display', screen: 'display', sound: 'sound', audio: 'sound', network: 'network', internet: 'network', wifi: 'wifi', 'wi-fi': 'wifi', wireless: 'wifi', bluetooth: 'bluetooth', apps: 'apps', applications: 'apps', storage: 'storage', update: 'windows-update', 'windows update': 'windows-update', privacy: 'privacy' };
      const settingsPage = settingsPages[pageName];
      if (settingsPage) return make('system-operation', .92, { action: 'open-settings', settingsPage }, false);
    }
    if (/\b(volume|mute|unmute|shutdown|restart|sleep|lock)\b|volume|mute|restart pannu/i.test(lower)) return make('system-operation', .9, { ...entities, action: commandWord(lower, ['volume', 'mute', 'shutdown', 'restart', 'sleep', 'lock']) }, false);
    if (/\b(?:inspect|show|list)\b.*\b(?:accessible )?(?:controls?|current window|active window)\b|(?:current|active) window.*\b(?:controls?|inspect)\b/i.test(lower)) {
      return make('application-control', .9, { ...entities, action: /controls?/i.test(lower) ? 'inspect-controls' : 'inspect-foreground' }, false);
    }
    if (/\bfocus\s+(?:the\s+)?(?:current|active|foreground)(?:\s+foreground)?\s+window\b/i.test(lower)) return make('application-control', .9, { action: 'inspect-foreground' }, false);
    if (/\b(minimize|maximize|restore)\s+(?:the\s+)?(?:current|active)\s+window\b/i.test(lower)) return make('application-control', .88, { ...entities, action: lower.match(/\b(minimize|maximize|restore)\b/)?.[0] }, false);
    if (/\b(?:tabs?|new tab)\b/i.test(lower)) {
      const action = /\b(?:list|show)\b/i.test(lower) ? 'list-tabs'
        : /\b(?:close)\b/i.test(lower) ? 'close-tab'
          : /\b(?:switch|select)\b/i.test(lower) ? 'select-tab'
            : /\b(?:new|open)\b/i.test(lower) ? 'new-tab' : undefined;
      if (action) return make('browser-operation', entities.browser && (!['close-tab', 'select-tab'].includes(action) || entities.tabTitlePrefix) ? .9 : .5, { ...entities, action }, false, !entities.browser ? 'Which browser: Chrome or Edge?' : 'Which tab title should I use?');
    }
    if (/\b(?:navigate|go to)\b/i.test(lower) && entities.website) return make('browser-operation', entities.browser ? .9 : .5, { ...entities, action: 'navigate' }, false, 'Which browser: Chrome or Edge?');
    if (/\b(?:list|show)\b.*\bwindows\b/i.test(lower)) return make('application-control', .9, { action: 'list-windows' }, false);
    if (/\b(?:switch to|focus)\s+(?:the\s+)?(?:app\s+|application\s+)?[\w .-]{2,50}/i.test(lower) && entities.application) return make('application-control', .87, { ...entities, action: 'switch' }, false);
    if (/\b(?:list|show|find)\b.*\b(?:browser )?profiles?\b|\bbrowser profiles?\b/i.test(lower)) return make('browser-operation', .9, { ...entities, action: 'discover-profiles' }, false);
    if (/\b(browser|website|web site|url|google|search web|tab)\b|website|browser|google la/i.test(lower) || (Boolean(entities.website) && !/\b(file|folder|directory)\b/.test(lower))) return make('browser-operation', .86, { ...entities, action: lower.includes('search') || lower.includes('google') ? 'search-web' : 'open-website' }, false);
    if (/\b(file|folder|directory|document|download|copy|move|rename|delete|remove|create folder|find|pdf|presentation|spreadsheet|image|video|audio|excel|powerpoint)\b|கோப்பு|கோப்பை|folder|file thedu|thedu/i.test(lower)) {
      const operation = /\b(find|search|thedu)\b/i.test(lower) || lower.includes('தேடு') ? 'file-search' : 'file-operation';
      const word = commandWord(lower, ['find', 'search', 'delete', 'remove', 'copy', 'move', 'rename', 'create', 'read', 'open', 'download']);
      if (!entities.fileType && !entities.fileName) {
        const searchText = text.replace(/\s+in\s+(?:my\s+)?approved\s+(?:YLW\s+)?(?:folders|directories)\s*[.!?]*$/i, '');
        const target = searchText.match(/\b(?:find|search|open)\s+(?:(?:a|an|my|the|latest)\s+)?(.+?)(?:\s+(?:folder|file|document|directory))?\s*[.!?]*$/i)?.[1]?.trim();
        if (target && !/^(?:it|this|that)$/i.test(target)) entities.fileName = target;
      }
      const action = word === 'create' && /\bfolder\b/i.test(lower) ? 'create-folder' : word === 'remove' ? 'delete' : word === 'download' ? 'download' : word === 'open' && (entities.fileType || /\bfolder\b/i.test(lower)) ? /\blatest\b/i.test(lower) ? 'open-latest' : 'open-matching' : word;
      const clarification = action === 'download' && !entities.downloadUrl ? 'Which HTTPS download link should I use?' : action === 'download' && !entities.fileName ? 'Choose the full destination filename inside an approved YLW folder.' : operation === 'file-operation' && !entities.fileName && !entities.folder && !entities.fileType ? 'Which file or folder should I use?' : undefined;
      return make(operation, entities.fileType ? .88 : entities.fileName || entities.folder || /\b(delete|copy|move|rename|create|download)\b/i.test(lower) ? .86 : .58, { ...entities, action }, false, clarification);
    }
    if (/\b(open|launch|start|run|close|quit|switch)\b|திறக்க|moodu|thira/i.test(lower)) return make('application-control', entities.application ? .87 : .55, { ...entities, action: commandWord(lower, ['open', 'launch', 'start', 'run', 'close', 'quit', 'switch']) }, false, entities.application ? undefined : 'Which application do you mean?');
    if (TASK_WORDS.test(text)) return this.ambiguous('I recognized a local task, but need more detail before planning it.');
    return make('conversation', .78, entities, true);
  }

  private resolveReferences(entities: LocalEntities, text: string): LocalEntities {
    if (!FOLLOW_UP.test(text) || !hasReferenceAction(text) || !this.lastTask) return entities;
    const referencePlaceholders = new Set(['it', 'this', 'that', 'them', 'same', 'previous', 'earlier']);
    const explicit = Object.fromEntries(Object.entries(entities).filter(([, value]) => value !== undefined && !(typeof value === 'string' && referencePlaceholders.has(value.trim().toLowerCase()))));
    return { ...this.lastTask.entities, ...explicit };
  }

  private ambiguous(clarification: string): LocalIntent { return make('ambiguous-task', .3, {}, false, clarification); }
}

function normalizeTanglish(text: string): string {
  const value = text.trim();
  const tamilCompact = value.normalize('NFC').replace(/[\s.,!?।]+/gu, '');
  if (tamilCompact === 'கால்குலேட்டரைத்திற' || tamilCompact === 'கால்குலேட்டரைத் திற') return 'open calculator';
  if (/^(?:calculator|calc)(?:[- ]ai)?(?:-a)?\s+(?:thira|thir|open pannu|open pannunga)$/i.test(value)) return 'open calculator';
  if (/^(?:chrome\s+)?open\s+panni\s+youtube\s+la\s+(?:video\s+)?play\s+pannu$/i.test(value)) return 'open YouTube in Chrome';
  const play = value.match(/^(?:chrome\s+)?(?:youtube\s+la\s+)?(.+?)\s+(?:video\s+)?play\s+pannu$/i);
  if (play && /youtube|chrome/i.test(value)) return `play ${play[1].trim()} on YouTube in Chrome`;
  return value;
}

function normalizeEnglishComputerIntent(text: string): string {
  let value = text
    .replace(/^ylw[, ]+/i, '')
    .replace(/^i(?:'d| would) like to\s+/i, '')
    .replace(/^i want to\s+/i, '')
    .replace(/^i need (?:you )?to\s+/i, '')
    .replace(/\b(?:can|could|would)\s+(?:you|u)\s+(?:please\s+)?mind\s+(?:to\s+)?(?:opening|launching|starting)\b/gi, ' open')
    .replace(/\b(?:can|could|would)\s+(?:you|u)\b/gi, ' ')
    .replace(/\b(?:please|plz)\b/gi, ' ')
    .replace(/\bkindly\b/gi, ' ')
    .replace(/\b(?:open|start|bring|pull|fire)\s+up\b/gi, ' open ')
    .replace(/\bso\s+i\s+can\b[\s\S]*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const commandWords = ['open', 'launch', 'start', 'run', 'close', 'quit', 'switch', 'find', 'search', 'delete', 'remove', 'copy', 'move', 'rename', 'create', 'read', 'show', 'inspect', 'maximize', 'minimize', 'restore', 'play', 'pause', 'resume', 'toggle', 'mute', 'unmute', 'download', 'install', 'make', 'build', 'generate', 'produce', 'duplicate', 'relocate', 'extract', 'unzip', 'unpack', 'decompress', 'please'];
  const leading = value.match(/^(\s*)([a-z]{3,20})([\s\S]*)$/i);
  if (leading) {
    const word = leading[2]; const lower = word.toLowerCase();
    const startsWithQuestionWord = /^(?:how|what|why|when|where|who|which|do|does|did|is|are|can|could|would|will|have|has)\b/i.test(value);
    if (!commandWords.includes(lower) && !startsWithQuestionWord) {
    const ranked = commandWords.map((candidate) => ({ candidate, distance: editDistance(lower, candidate) })).sort((a, b) => a.distance - b.distance);
    const maximumDistance = lower.length <= 5 ? 1 : 2;
      if (ranked[0].distance <= maximumDistance && ranked[0].distance < ranked[1].distance) value = `${leading[1]}${ranked[0].candidate}${leading[3]}`;
    }
  }
  value = value.replace(/\bcalc\b/gi, 'calculator').replace(/\bcalclator\b/gi, 'calculator');
  value = value.replace(/\bswitch\s+(?:the\s+)?(?:foreground|active(?:\s+window)?)\s+to\b/i, 'switch to');
  value = value.replace(/\bbring\s+(?:the\s+)?(.+?)\s+(?:back\s+)?(?:to\s+the\s+)?(?:front|foreground)\b/i, 'switch to $1');
  value = value
    .replace(/\b(?:make|build|generate|produce)\b(?=\s+(?:me\s+)?(?:(?:a|an|the)\s+)?(?:folder|directory|file|document|spreadsheet|workbook|presentation|pdf|word|excel|powerpoint)\b)/gi, 'create')
    .replace(/\bduplicate\b/gi, 'copy')
    .replace(/\brelocate\b/gi, 'move')
    .replace(/\b(?:unpack|unzip|decompress)\b/gi, 'extract');
  if (/\b(?:app|application|calculator)\b/i.test(value)) value = value.replace(/\b(?:launch|start|run)\b/gi, 'open');
  return correctKnownApplicationTarget(value);
}

function correctKnownApplicationTarget(value: string): string {
  const ending = value.match(/\s+for\s+me[.!?]*\s*$/i)?.[0] ?? value.match(/[.!?]*\s*$/)?.[0] ?? '';
  let body = ending ? value.slice(0, -ending.length) : value;
  const applicationSuffix = body.match(/\s+(app|application|program)$/i)?.[0] ?? '';
  if (applicationSuffix) body = body.slice(0, -applicationSuffix.length);
  const match = body.match(/^(\s*(?:open|launch|start|run|close|quit|switch\s+to|focus)\s+(?:(?:the|my)\s+)?(?:app(?:lication)?\s+)?)([\s\S]+?)\s*$/i);
  if (!match) return value;
  const input = match[2].toLowerCase().replace(/\s+/g, ' ');
  if (!/^[a-z][a-z0-9]*(?:\s+[a-z][a-z0-9]*)?$/.test(input)) return value;
  const aliases: Record<string, string> = { calc: 'calculator', 'file explorer': 'file explorer', 'vs code': 'vs code', vscode: 'vscode' };
  const applications = ['calculator', 'notepad', 'explorer', 'file explorer', 'edge', 'chrome', 'vscode', 'vs code'];
  const exact = aliases[input] ?? applications.find((name) => name === input);
  if (exact) return `${match[1]}${exact}${applicationSuffix}${ending}`;
  const ranked = applications.map((candidate) => ({ candidate, distance: editDistance(input, candidate) })).sort((a, b) => a.distance - b.distance);
  const maximumDistance = input.length <= 5 ? 1 : 2;
  if (ranked[0].distance > maximumDistance || ranked[0].distance === ranked[1]?.distance) return value;
  return `${match[1]}${ranked[0].candidate}${applicationSuffix}${ending}`;
}

function editDistance(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let previous = row[0]; row[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const current = row[rightIndex];
      row[rightIndex] = Math.min(row[rightIndex] + 1, row[rightIndex - 1] + 1, previous + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[right.length];
}

function hasTaskTarget(entities: LocalEntities): boolean {
  return Boolean(entities.application || entities.fileName || entities.destination || entities.website || entities.profileId || entities.tabTitlePrefix || entities.videoTitle || entities.channelName || entities.reminderId || entities.reminderQuery);
}

function hasReferenceAction(text: string): boolean {
  return /\b(?:open|launch|start|run|close|quit|switch|focus|read|show|delete|remove|copy|move|rename|search|find|play|pause|resume)\b/i.test(text);
}

function resolveSequentialReference(current: LocalIntent, previous: LocalIntent, text: string): LocalIntent {
  const action = commandWord(text.toLowerCase(), ['open', 'launch', 'start', 'close', 'quit', 'switch', 'focus', 'read', 'show', 'delete', 'remove', 'copy', 'move', 'rename']);
  if (!action) return current;
  if (previous.kind === 'application-control' && previous.entities.application && ['open', 'launch', 'start', 'close', 'quit', 'switch', 'focus'].includes(action)) {
    const normalizedAction = ['close', 'quit'].includes(action) ? 'close' : ['switch', 'focus'].includes(action) ? 'switch' : 'open';
    const entities = { ...current.entities, application: previous.entities.application, action: normalizedAction };
    return make('application-control', .9, entities, false);
  }
  const priorFile = previous.entities.destination ?? previous.entities.fileName;
  if (previous.kind !== 'file-operation' || !priorFile || !['open', 'read', 'delete', 'remove', 'copy', 'move', 'rename'].includes(action)) return current;
  const entities = { ...current.entities, action: action === 'remove' ? 'delete' : action };
  if (['copy', 'move', 'rename'].includes(action)) {
    const destination = current.entities.destination ?? (current.entities.fileName && current.entities.fileName !== priorFile ? current.entities.fileName : undefined);
    if (destination) return make('file-operation', .9, { ...entities, source: priorFile, destination }, false);
    return current;
  }
  return make('file-operation', .9, { ...entities, fileName: priorFile, ...(previous.entities.fileType ? { fileType: previous.entities.fileType } : {}) }, false);
}

function make(kind: LocalIntentKind, confidence: number, entities: LocalEntities, cloudAllowed: boolean, clarification?: string): LocalIntent {
  return { kind, confidence, entities, steps: [{ kind, action: entities.action ?? kind, entities }], cloudAllowed, clarification: confidence < .7 && !cloudAllowed ? clarification ?? 'Could you clarify the requested local action?' : clarification };
}
function isTask(kind: LocalIntentKind): boolean { return ['file-search', 'file-operation', 'application-control', 'browser-operation', 'system-operation', 'reminder', 'ambiguous-task', 'unsupported'].includes(kind); }
function splitSteps(text: string): string[] { return text.split(/\band\s+then\b|\b(?:then|after that|apram|appuram)\b|\band\s+(?=(?:open|launch|start|run|close|quit|switch|find|search|play|pause|resume|create|copy|move|rename)\b)/i).map((part) => part.trim()).filter(Boolean).slice(0, 7); }
function commandWord(text: string, words: string[]): string | undefined { return words.find((word) => new RegExp(`\\b${word}\\b`, 'i').test(text)); }
function isConceptualQuestion(text: string): boolean {
  const value = text.trim();
  return /^(?:(?:can|could|would|will)\s+(?:you|u)\s+)?(?:explain|describe|tell me)\s+(?:how|what|why)\b/i.test(value)
    || /^(?:how|what|why)\s+(?:does|do|is|are|can|could|would)\b/i.test(value);
}
function spreadsheetColumn(value: number): string { let output = ''; while (value > 0) { value -= 1; output = String.fromCharCode(65 + value % 26) + output; value = Math.floor(value / 26); } return output; }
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
  else {
    const namedProfile = text.match(/\bopen\s+(.{1,80}?)\s+profile\s+in\s+(?:chrome|edge)\b/i);
    if (namedProfile && !/[\\/:]/.test(namedProfile[1])) entities.profileId = namedProfile[1].trim();
  }
  const tabTitle = text.match(/\btab\s+(?:named\s+|titled\s+)?["']?([^"']+?)["']?\s*$/i);
  if (tabTitle && !/^(?:in|on|for|new)$/i.test(tabTitle[1].trim())) entities.tabTitlePrefix = tabTitle[1].trim();
  const website = text.match(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.[a-z]{2,}(?:\/[^\s]*)?/i)?.[0];
  if (website && !quotedPaths.some((filePath) => filePath.toLowerCase().includes(website.toLowerCase()))) entities.website = website;
  const downloadUrl = text.match(/https:\/\/[^\s<>"']+/i)?.[0]?.replace(/[),.;]+$/, '');
  if (downloadUrl) entities.downloadUrl = downloadUrl;
  const fileType = text.match(/\b(pdf|document|presentation|spreadsheet|image|video|audio|excel|powerpoint|word|docx|xlsx|pptx)\b/i)?.[1]?.toLowerCase();
  if (fileType) entities.fileType = ({ excel: 'xlsx', powerpoint: 'pptx', presentation: 'pptx', spreadsheet: 'xlsx' } as Record<string, string>)[fileType] ?? fileType;
  const named = text.match(/\b(?:file|folder|app(?:lication)?)\s+(?:named\s+)?["']?([^"'.,]+)["']?/i);
  if (named && !quotedPaths[0] && !/^(?:in|from|under|inside|within|of|on|for|with)\b/i.test(named[1].trim())) { if (/folder/i.test(named[0])) entities.folder = named[1].trim(); else if (/app/i.test(named[0])) entities.application = named[1].trim(); else entities.fileName = named[1].trim(); }
  const app = text.match(/\b(?:open|launch|start|run|close|quit|switch to|focus)\s+([\w .-]{2,50})/i);
  if (app && !entities.application) {
    const candidate = app[1];
    const goalTail = candidate.search(/\s+(?:and|so|then|while)\s+(?:(?:please|just)\s+)?(?:a|an|the|it|its|this|that|leave|keep|make|ensure|show|display|put|have|save|search|go|navigate|maximize|minimize|restore|focus|switch|use|create)\b/i);
    const applicationName = (goalTail >= 0 ? candidate.slice(0, goalTail) : candidate)
      .replace(/^(?:the\s+)?(?:app(?:lication)?\s+)?/i, '')
      .replace(/\b(?:app|application|program)\b/gi, '')
      .replace(/[.,!?]+$/g, '')
      .trim();
    if (applicationName) entities.application = applicationName;
  }
  const query = text.match(/\b(?:search(?: for)?|google)\s+(.+)/i);
  if (query) entities.searchQuery = query[1].trim();
  return entities;
}
function parseReminder(text: string): Pick<LocalEntities, 'reminderTitle' | 'reminderDueAt' | 'reminderRecurrence'> | undefined {
  const timing = text.match(/\b(?:after|in)\s+(\d{1,5})\s*(seconds?|minutes?|hours?|days?)\b/i);
  const absolute = text.match(/\bat\s+(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?(?::\d{2})?)\b/i);
  const daily = /\bdaily\b/i.test(text);
  const hasNaturalDateOrClock = /\b(?:tomorrow|today|morning|afternoon|evening|night)\b|\bat\s+\d{1,2}(?::\d{2})?\b/i.test(text);
  const naturalClock = hasNaturalDateOrClock ? text.match(/\b(?:(morning|afternoon|evening|night)\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.m\.|p\.m\.|am|pm)?\s*(?:o'?clock)?\b/i) : undefined;
  if (!timing && !absolute && !naturalClock) return undefined;
  let dueAt: number;
  if (timing) dueAt = Date.now() + Number(timing[1]) * ({ second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[timing[2].toLowerCase().replace(/s$/, '') as 'second' | 'minute' | 'hour' | 'day']);
  else if (absolute) dueAt = Date.parse(absolute[1]);
  else {
    const hourRaw = Number(naturalClock![2]); const minute = Number(naturalClock![3] ?? 0);
    if (hourRaw > 12 || minute > 59 || hourRaw < 1) return undefined;
    const period = (naturalClock![4] ?? '').toLowerCase().replaceAll('.', '');
    const part = naturalClock![1]?.toLowerCase();
    let hour = hourRaw;
    if (period === 'pm' && hour < 12) hour += 12;
    if (period === 'am' && hour === 12) hour = 0;
    if (!period && (part === 'afternoon' || part === 'evening' || part === 'night') && hour < 12) hour += 12;
    const next = new Date(); next.setHours(hour, minute, 0, 0); if (/\btomorrow\b/i.test(text)) next.setDate(next.getDate() + 1); else if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1); dueAt = next.getTime();
  }
  if (!Number.isFinite(dueAt) || dueAt <= Date.now()) return undefined;
  const reminderBody = text.match(/\b(?:remind me to|reminder to|remember to)\s+(.+)$/i)?.[1];
  const prefix = reminderBody ?? text.replace(/^\s*(?:ylw[, ]*)?(?:remind me|edit reminder\s+[0-9a-f-]+\s+to)\s*/i, '');
  const title = prefix.replace(timing?.[0] ?? absolute?.[0] ?? naturalClock?.[0] ?? '', '').replace(/\bdaily\b/i, '').replace(/\b(?:tomorrow|every day)\b/i, '').replace(/\bat\s+to\s+/i, '').replace(/^(?:(?:at|to)\s+)+/i, '').replace(/^(?:at\s+)?to\s+/i, '').trim().replace(/[.,]+$/, '').trim();
  if (!title || title.length > 240) return undefined;
  return { reminderTitle: title, reminderDueAt: new Date(dueAt).toISOString(), ...(daily ? { reminderRecurrence: 'daily' as const } : {}) };
}
