// Finds times in free text and rewrites them, in place, in the reader's timezone.
// JavaScript port of src/TimeParser.cs for the website's live demo. Keep the two in step: site/test/run.js runs
// tests/cases.txt against this file and checks its zone lists against the C# ones.
// Patterns stay in the C# file's regex dialect and are translated by rx(), so they can be compared line by line.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./windows-zones.js"));
  else root.TimeParser = factory(root.WindowsZones);
})(typeof self !== "undefined" ? self : this, function (windowsZones) {
  "use strict";

  const MIN = 60000, DAY = 86400000;
  const R = String.raw;
  const MARK = "\uE000";   // stands where a date was, as in "3pm Friday CST"
  const settings = { dayFirst: false };   // true where 3/4 means 3 April

  // ---- Regex dialect ---------------------------------------------------------------------------------------------

  // Turns a .NET pattern into a JavaScript one that matches the same text in every browser:
  // - ignoreCase is spelled out letter by letter, because (?-i:...) switches it off for part of a pattern
  // - \w and \b count letters in any language, as .NET does (every \b in these patterns follows a word)
  // - $ also matches before a final line break, as .NET does
  function rx(source, ignoreCase, flags) {
    const word = R`\p{L}\p{N}_`;
    const both = c => c.toLowerCase() + c.toUpperCase();
    const groups = [];
    let out = "", inClass = false, fold = ignoreCase;
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (c === "\\") {
        const next = source[++i];
        out += next === "w" ? (inClass ? word : "[" + word + "]") : next === "b" ? "(?![" + word + "])" : "\\" + next;
      } else if (inClass) {
        if (c === "]") inClass = false;
        out += fold && /[a-z]/i.test(c) ? both(c) : c;
      } else if (c === "[") {
        inClass = true;
        out += c;
      } else if (c === "(") {
        groups.push(fold);
        const head = /^\((?:\?-i:|\?<[a-z]\w*>|\?<?[=!]|\?:)?/i.exec(source.slice(i, i + 40))[0];
        if (head === "(?-i:") { fold = false; out += "(?:"; } else out += head;
        i += head.length - 1;
      } else if (c === ")") {
        fold = groups.pop();
        out += c;
      } else if (c === "$") out += R`(?=\n?$)`;
      else out += fold && /[a-z]/i.test(c) ? "[" + both(c) + "]" : c;
    }
    return new RegExp(out, "u" + (flags || ""));
  }

  const esc = s => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

  // ---- Dates as plain numbers ------------------------------------------------------------------------------------
  // A wall-clock time is the milliseconds UTC would show for the same digits, so no browser timezone leaks in.

  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function utc(year, month, day) { const d = new Date(0); d.setUTCFullYear(year, month - 1, day); return d.getTime(); }
  const dateOf = t => Math.floor(t / DAY) * DAY;
  const yearOf = t => new Date(t).getUTCFullYear();
  const hourOf = t => new Date(t).getUTCHours();
  const weekday = t => new Date(t).getUTCDay();
  const ddd = t => DAY_NAMES[weekday(t)].slice(0, 3);
  const daysInMonth = (year, month) => new Date(utc(year, month + 1, 0)).getUTCDate();

  // ---- Timezone arithmetic, standing in for .NET's TimeZoneInfo --------------------------------------------------

  const formats = new Map(), offsets = new Map(), standards = new Map();

  // Minutes east of UTC at an instant.
  function offsetAt(iana, ms) {
    const key = iana + "|" + Math.floor(ms / (15 * MIN));   // zones only change on quarter hours
    let off = offsets.get(key);
    if (off !== undefined) return off;
    let f = formats.get(iana);
    if (!f) formats.set(iana, f = new Intl.DateTimeFormat("en-US", { timeZone: iana, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }));
    const p = {};
    for (const part of f.formatToParts(ms)) p[part.type] = +part.value;
    off = Math.round((utc(p.year, p.month, p.day) + (p.hour * 60 + p.minute) * MIN - Math.floor(ms / MIN) * MIN) / MIN);
    if (offsets.size > 5000) offsets.clear();
    offsets.set(key, off);
    return off;
  }

  // The offset a zone keeps in winter. Summer time is anything else.
  function standard(iana, year) {
    const key = iana + "|" + year;
    if (!standards.has(key)) standards.set(key, Math.min(offsetAt(iana, utc(year, 1, 1)), offsetAt(iana, utc(year, 7, 1))));
    return standards.get(key);
  }

  class Tz {
    constructor(id, iana, displayName) { this.id = id; this.iana = iana; this.displayName = displayName; }

    offsetUtc(ms) { return offsetAt(this.iana, ms); }

    // For a wall-clock time. An hour that happens twice or not at all counts as standard time, as in .NET.
    offsetWall(wall) {
      const before = offsetAt(this.iana, wall - DAY), after = offsetAt(this.iana, wall + DAY);
      if (before === after) return before;
      const fitsBefore = offsetAt(this.iana, wall - before * MIN) === before, fitsAfter = offsetAt(this.iana, wall - after * MIN) === after;
      return fitsBefore && !fitsAfter ? before : fitsAfter && !fitsBefore ? after : Math.min(before, after);
    }

    isDstUtc(ms) { return this.offsetUtc(ms) !== standard(this.iana, yearOf(ms)); }
    isDstWall(wall) { return this.offsetWall(wall) !== standard(this.iana, yearOf(wall)); }
  }

  // ---- Zones -----------------------------------------------------------------------------------------------------

  // abbreviation | Windows zone id | S(tandard) D(aylight) or - | flags
  // flag s: unlikely to be an ordinary word, so lower case and standalone use are accepted
  // flag u: US/Canada, where a bare "2:00" usually means the afternoon
  const TABLE = [
    "ET|Eastern Standard Time|-|su", "EST|Eastern Standard Time|S|su", "EDT|Eastern Standard Time|D|su",
    "CT|Central Standard Time|-|su", "CST|Central Standard Time|S|su", "CDT|Central Standard Time|D|su",
    "MT|Mountain Standard Time|-|su", "MST|Mountain Standard Time|S|su", "MDT|Mountain Standard Time|D|su",
    "PT|Pacific Standard Time|-|su", "PST|Pacific Standard Time|S|su", "PDT|Pacific Standard Time|D|su",
    "AKT|Alaskan Standard Time|-|su", "AKST|Alaskan Standard Time|S|su", "AKDT|Alaskan Standard Time|D|su",
    "HST|Hawaiian Standard Time|S|su", "AST|Atlantic Standard Time|S|su", "ADT|Atlantic Standard Time|D|su",
    "NST|Newfoundland Standard Time|S|su", "NDT|Newfoundland Standard Time|D|su", "BST|GMT Standard Time|D|s",
    "WET|GMT Standard Time|S|", "WEST|GMT Standard Time|D|", "CET|Romance Standard Time|S|s",
    "CEST|Romance Standard Time|D|s", "EET|FLE Standard Time|S|s", "EEST|FLE Standard Time|D|s",
    "MSK|Russian Standard Time|-|s", "TRT|Turkey Standard Time|-|s", "IST|India Standard Time|-|s",
    "PKT|Pakistan Standard Time|-|s", "GST|Arabian Standard Time|-|s", "SGT|Singapore Standard Time|-|s",
    "PHT|Singapore Standard Time|-|s", "HKT|China Standard Time|-|s", "ICT|SE Asia Standard Time|-|",
    "WIB|SE Asia Standard Time|-|s", "JST|Tokyo Standard Time|-|s", "KST|Korea Standard Time|-|s",
    "AEST|AUS Eastern Standard Time|S|s", "AEDT|AUS Eastern Standard Time|D|s", "ACST|Cen. Australia Standard Time|S|s",
    "ACDT|Cen. Australia Standard Time|D|s", "AWST|W. Australia Standard Time|-|s", "NZST|New Zealand Standard Time|S|s",
    "NZDT|New Zealand Standard Time|D|s", "SAST|South Africa Standard Time|-|s", "CAT|South Africa Standard Time|-|",
    "EAT|E. Africa Standard Time|-|", "WAT|W. Central Africa Standard Time|-|", "MYT|Singapore Standard Time|-|s",
    "NPT|Nepal Standard Time|-|s", "IDT|Israel Standard Time|D|s", "BRT|E. South America Standard Time|-|s",
    "ART|Argentina Standard Time|-|", "COT|SA Pacific Standard Time|-|", "CLT|Pacific SA Standard Time|-|s"
  ];

  // Accepted only when followed by the word "time", as in "3pm London time".
  const PLACES = [
    "London|GMT Standard Time", "UK|GMT Standard Time", "Dublin|GMT Standard Time", "Lisbon|GMT Standard Time",
    "British Summer|GMT Standard Time", "Greenwich Mean|UTC", "Paris|Romance Standard Time",
    "Madrid|Romance Standard Time", "Brussels|Romance Standard Time", "Berlin|W. Europe Standard Time",
    "Amsterdam|W. Europe Standard Time", "Rome|W. Europe Standard Time", "Stockholm|W. Europe Standard Time",
    "Zurich|W. Europe Standard Time", "New York|Eastern Standard Time", "Boston|Eastern Standard Time",
    "Atlanta|Eastern Standard Time", "Toronto|Eastern Standard Time", "Chicago|Central Standard Time",
    "Dallas|Central Standard Time", "Houston|Central Standard Time", "Austin|Central Standard Time",
    "Texas|Central Standard Time", "Denver|Mountain Standard Time", "Arizona|US Mountain Standard Time",
    "Phoenix|US Mountain Standard Time", "Los Angeles|Pacific Standard Time", "California|Pacific Standard Time",
    "Seattle|Pacific Standard Time", "San Francisco|Pacific Standard Time", "Vancouver|Pacific Standard Time",
    "India|India Standard Time", "Mumbai|India Standard Time", "Bangalore|India Standard Time",
    "Delhi|India Standard Time", "Singapore|Singapore Standard Time", "Hong Kong|China Standard Time",
    "Beijing|China Standard Time", "Shanghai|China Standard Time", "China|China Standard Time",
    "Tokyo|Tokyo Standard Time", "Japan|Tokyo Standard Time", "Seoul|Korea Standard Time",
    "Sydney|AUS Eastern Standard Time", "Melbourne|AUS Eastern Standard Time", "Brisbane|E. Australia Standard Time",
    "Perth|W. Australia Standard Time", "Auckland|New Zealand Standard Time", "Dubai|Arabian Standard Time",
    "Israel|Israel Standard Time", "Tel Aviv|Israel Standard Time", "NYC|Eastern Standard Time",
    "NY|Eastern Standard Time", "New Jersey|Eastern Standard Time", "Florida|Eastern Standard Time",
    "Miami|Eastern Standard Time", "Orlando|Eastern Standard Time", "Philadelphia|Eastern Standard Time",
    "Washington|Eastern Standard Time", "DC|Eastern Standard Time", "Detroit|Eastern Standard Time",
    "Charlotte|Eastern Standard Time", "Montreal|Eastern Standard Time", "Ottawa|Eastern Standard Time",
    "Minneapolis|Central Standard Time", "Milwaukee|Central Standard Time", "Nashville|Central Standard Time",
    "New Orleans|Central Standard Time", "Kansas City|Central Standard Time", "St. Louis|Central Standard Time",
    "San Antonio|Central Standard Time", "Oklahoma|Central Standard Time", "Colorado|Mountain Standard Time",
    "Utah|Mountain Standard Time", "Salt Lake City|Mountain Standard Time", "Calgary|Mountain Standard Time",
    "Edmonton|Mountain Standard Time", "LA|Pacific Standard Time", "SF|Pacific Standard Time",
    "San Diego|Pacific Standard Time", "San Jose|Pacific Standard Time", "Las Vegas|Pacific Standard Time",
    "Vegas|Pacific Standard Time", "Portland|Pacific Standard Time", "Honolulu|Hawaiian Standard Time",
    "Mexico City|Central Standard Time (Mexico)", "Brazil|E. South America Standard Time",
    "Sao Paulo|E. South America Standard Time", "Buenos Aires|Argentina Standard Time", "England|GMT Standard Time",
    "Ireland|GMT Standard Time", "Scotland|GMT Standard Time", "Edinburgh|GMT Standard Time",
    "Manchester|GMT Standard Time", "Portugal|GMT Standard Time", "France|Romance Standard Time",
    "Spain|Romance Standard Time", "Barcelona|Romance Standard Time", "Belgium|Romance Standard Time",
    "Copenhagen|Romance Standard Time", "Denmark|Romance Standard Time", "Germany|W. Europe Standard Time",
    "Munich|W. Europe Standard Time", "Frankfurt|W. Europe Standard Time", "Hamburg|W. Europe Standard Time",
    "Netherlands|W. Europe Standard Time", "Italy|W. Europe Standard Time", "Milan|W. Europe Standard Time",
    "Sweden|W. Europe Standard Time", "Switzerland|W. Europe Standard Time", "Geneva|W. Europe Standard Time",
    "Austria|W. Europe Standard Time", "Vienna|W. Europe Standard Time", "Norway|W. Europe Standard Time",
    "Oslo|W. Europe Standard Time", "Poland|Central European Standard Time", "Warsaw|Central European Standard Time",
    "Krakow|Central European Standard Time", "Prague|Central Europe Standard Time",
    "Budapest|Central Europe Standard Time", "Finland|FLE Standard Time", "Helsinki|FLE Standard Time",
    "Kyiv|FLE Standard Time", "Greece|GTB Standard Time", "Athens|GTB Standard Time", "Bucharest|GTB Standard Time",
    "Romania|GTB Standard Time", "Turkey|Turkey Standard Time", "Istanbul|Turkey Standard Time",
    "Moscow|Russian Standard Time", "Cairo|Egypt Standard Time", "Egypt|Egypt Standard Time",
    "South Africa|South Africa Standard Time", "Johannesburg|South Africa Standard Time",
    "Cape Town|South Africa Standard Time", "Nairobi|E. Africa Standard Time", "Kenya|E. Africa Standard Time",
    "Lagos|W. Central Africa Standard Time", "Nigeria|W. Central Africa Standard Time", "Indian|India Standard Time",
    "New Delhi|India Standard Time", "Hyderabad|India Standard Time", "Chennai|India Standard Time",
    "Pune|India Standard Time", "Kolkata|India Standard Time", "Bengaluru|India Standard Time",
    "Pakistan|Pakistan Standard Time", "Karachi|Pakistan Standard Time", "Lahore|Pakistan Standard Time",
    "Bangkok|SE Asia Standard Time", "Thailand|SE Asia Standard Time", "Vietnam|SE Asia Standard Time",
    "Hanoi|SE Asia Standard Time", "Jakarta|SE Asia Standard Time", "Manila|Singapore Standard Time",
    "Philippines|Singapore Standard Time", "Philippine|Singapore Standard Time", "Malaysia|Singapore Standard Time",
    "Kuala Lumpur|Singapore Standard Time", "Taiwan|Taipei Standard Time", "Taipei|Taipei Standard Time",
    "Korea|Korea Standard Time", "UAE|Arabian Standard Time", "Abu Dhabi|Arabian Standard Time",
    "New Zealand|New Zealand Standard Time"
  ];

  // Calendar apps and developers write these.
  const ALIASES = [
    "US/Eastern|Eastern Standard Time", "US/Central|Central Standard Time", "US/Mountain|Mountain Standard Time",
    "US/Pacific|Pacific Standard Time", "America/New_York|Eastern Standard Time",
    "America/Toronto|Eastern Standard Time", "America/Chicago|Central Standard Time",
    "America/Denver|Mountain Standard Time", "America/Phoenix|US Mountain Standard Time",
    "America/Los_Angeles|Pacific Standard Time", "Europe/London|GMT Standard Time", "Europe/Paris|Romance Standard Time",
    "Europe/Berlin|W. Europe Standard Time", "Asia/Kolkata|India Standard Time", "Asia/Tokyo|Tokyo Standard Time",
    "Asia/Singapore|Singapore Standard Time", "Asia/Shanghai|China Standard Time",
    "Australia/Sydney|AUS Eastern Standard Time"
  ];

  // Abbreviations that mean different places. The usual meaning is kept, since a place mentioned nearby
  // doesn't prove anything ("3pm CST with the Beijing team"), but the popup points out the other one.
  const AMBIGUOUS = [
    ["CST", "China|Chinese|Beijing|Shanghai|Shenzhen|Taiwan|Taipei", "US Central", "China"],
    ["PST", "Philippines?|Filipino|Manila|Cebu", "US Pacific", "Philippine"],
    ["IST", "Israel|Tel Aviv|Jerusalem", "India", "Israel"],
    ["IST", "Ireland|Irish|Dublin|Cork", "India", "Irish"],
    ["AST", "Saudi|Riyadh|Jeddah|Kuwait|Qatar|Doha|Bahrain|Iraq|Baghdad|Arabia", "Atlantic", "Arabia"],
    ["BST", "Bangladesh|Dhaka", "British", "Bangladesh"]
  ];

  const zoneList = windowsZones.map(z => new Tz(z[0], z[1], z[2]));
  const byId = new Map(zoneList.map(t => [t.id, t]));
  const norm = s => s.trim().replace(/\s+/g, " ").toUpperCase();

  const Abbr = new Map(TABLE.map(row => { const c = row.split("|"); return [c[0], c]; }));
  const Place = new Map(PLACES.map(row => { const c = row.split("|"); return [c[0].toUpperCase(), c[1]]; }));
  const Alias = new Map(ALIASES.map(row => { const c = row.split("|"); return [c[0].toUpperCase(), c[1]]; }));
  // Outlook and Teams invites spell zones like "(UTC-06:00) Central Time (US & Canada)".
  const Display = new Map(zoneList.map(t => [norm(t.displayName), t]));
  const ambiguous = AMBIGUOUS.map(row => ({ row, mentions: rx(R`(?<!\w)(?:` + row[1] + R`)(?!\w)`, true) }));

  const longestFirst = names => names.slice().sort((a, b) => b.length - a.length).map(esc).join("|");

  const Zones = (function () {
    const display = longestFirst([...Display.values()].map(t => t.displayName));
    const offset = R`(?:GMT|UTC)(?:[+\-−]\d{1,2}(?::?\d{2})?|\s[+\-−](?:1[0-4]|\d)(?!:))(?!\d|:|\s*[ap]\.?m|\s*(?:UTC|GMT))`;
    const european = R`central european(?:\s+(?:standard|summer))?\s+time`;
    const us = R`(?:US\s+)?(?:eastern|central|mountain|pacific|atlantic|alaska|hawaii)(?:\s+(?:standard|daylight))?`;
    const canada = R`(?:\s*\(US\s*&\s*Canada\))?`;
    const PlaceNames = "(?:" + longestFirst(PLACES.map(p => p.split("|")[0])) + ")";   // for "7pm in Chicago"
    const place = PlaceNames + R`(?:\s+(?:standard|local))?\s+time`;
    const alias = ALIASES.map(a => a.split("|")[0]).join("|");
    const both = R`(?:EST\s*/\s*EDT|CST\s*/\s*CDT|MST\s*/\s*MDT|PST\s*/\s*PDT)`;
    // "7pm Central" is a timezone, "7pm Central Park" is not.
    const named = us + R`(?:\s+time(?:\s?zone)?|(?!\s+(?:park|station|office|bank|library|hospital|high|avenue|ave|street|st|room|team|coast|market|rim|ocean|bar|grill|hotel)(?!\w)))` + canada;
    const safe = [...Abbr.values()].filter(c => c[3].includes("s")).map(c => c[0]).join("|");
    const risky = [...Abbr.values()].filter(c => !c[3].includes("s")).map(c => c[0]).join("|");

    return {
      PlaceNames,
      // for "7pm - CST", where a longer name could be anything
      Abbreviation: "(?:" + both + "|(?-i:" + safe + R`|GMT|UTC))(?!\w)`,
      // a zone written next to a time
      AfterTime: "(?:" + display + "|" + alias + "|" + both + "|" + offset + "|" + european + "|" + named + "|" + place +
        R`|your\s+time|(?:` + safe + R`|GMT|UTC)(?:\s+time(?:\s?zone)?(?!\w))?|(?-i:` + risky + R`|Z))(?!\w)`,
      // stricter, for a zone mentioned on its own
      Standalone: R`(?<!\w)(?<!,\s)(?:` + display + "|" + alias + "|" + both + "|" + offset + "|" + european + "|" + us + R`\s+time` + canada + "|" + place +
        "|(?-i:" + safe + R`|GMT|UTC))(?!\w)`
    };
  })();

  // tz null means a fixed offset, in minutes. saysDaylight: CST = false, CDT = true, CT = null.
  function zone(props) { return Object.assign({ tz: null, fixed: 0, written: null, saysDaylight: null, isUs: false, note: null }, props); }

  function zoneOffset(z, wall) { return z.tz == null ? z.fixed : z.tz.offsetWall(wall); }

  function fromId(windowsId, written) {
    const tz = byId.get(windowsId);
    if (!tz) throw new Error("Unknown timezone: " + windowsId);
    return zone({ tz, written });
  }

  function parse(written, local) {
    let s = norm(written);
    if (Display.has(s)) return zone({ tz: Display.get(s), written });
    if (Alias.has(s)) return fromId(Alias.get(s), written);
    if (/^[ECMP]ST ?\/ ?[ECMP]DT$/.test(s)) s = s[0] + "T";
    const bare = s.replace(/ TIME ?(?:ZONE)?$/, "");
    if (Abbr.has(bare) || bare === "GMT" || bare === "UTC") s = bare;
    if (s === "YOUR TIME") return zone({ tz: local, written });
    if (s === "GMT" || s === "UTC" || s === "Z") return zone({ written });

    let m = /^(?:GMT|UTC) ?([+\-−])(\d{1,2}):?(\d{2})?$/.exec(s);
    if (m) {
      const hours = +m[2], minutes = m[3] ? +m[3] : 0;
      if (hours > 14 || minutes > 59) return null;
      const off = hours * 60 + minutes;
      return zone({ fixed: m[1] === "+" ? off : -off, written });
    }

    const row = Abbr.get(s);
    if (row) {
      const z = fromId(row[1], written);
      z.isUs = row[3].includes("u");
      if (row[2] !== "-") z.saysDaylight = row[2] === "D";
      return z;
    }
    if (s.startsWith("CENTRAL EUROPEAN")) return fromId("Romance Standard Time", written);

    m = /^(?:US )?(EASTERN|CENTRAL|MOUNTAIN|PACIFIC|ATLANTIC|ALASKA|HAWAII)(?![A-Z0-9_])/.exec(s);
    if (m) {
      const name = m[1];
      const id = name === "ALASKA" ? "Alaskan" : name === "HAWAII" ? "Hawaiian" : name[0] + name.slice(1).toLowerCase();
      const z = fromId(id + " Standard Time", written);
      z.isUs = true;
      return z;
    }
    const placeName = s.replace(/(?:(?: STANDARD| LOCAL)? TIME)?$/, "");
    return Place.has(placeName) ? fromId(Place.get(placeName), written) : null;
  }

  function disambiguate(z, text) {
    if (z == null || z.written == null) return z;
    const w = z.written.trim().toUpperCase();
    for (const a of ambiguous)
      if (a.row[0] === w && a.mentions.test(text)) {
        z.note = "\"" + z.written.trim() + "\" was read as " + a.row[2] + " time. If they meant " + a.row[3] + " time, which the text mentions, use Read as.";
        return z;
      }
    if (w === "IST" && z.note == null) z.note = "\"IST\" was read as India time. If they meant Israel or Ireland, use Read as.";
    if (w === "AST" && z.note == null) z.note = "\"AST\" was read as Atlantic time. If they meant Arabia time, use Read as.";
    return z;
  }

  // Short label for the reader's own zone, such as EST or EDT depending on the date.
  function label(tz, utcMs) {
    const want = tz.isDstUtc(utcMs) ? "D" : "S";
    let id = tz.id;
    if (id === "UTC") return "UTC";
    if (id === "GMT Standard Time" && want === "S") return "GMT";
    // Zones that share their abbreviations with one in the table
    if (id === "W. Europe Standard Time" || id === "Central Europe Standard Time" || id === "Central European Standard Time") id = "Romance Standard Time";
    else if (id === "US Mountain Standard Time") id = "Mountain Standard Time";
    else if (id === "Canada Central Standard Time") id = "Central Standard Time";
    else if (id === "China Standard Time") id = "";   // its "CST" would look like US Central, so show the offset
    const rows = [...Abbr.values()];
    const row = rows.find(c => c[1] === id && c[2] === want) || rows.find(c => c[1] === id && c[2] === "-");
    if (row) return row[0];
    const off = tz.offsetUtc(utcMs), abs = Math.abs(off);
    return "GMT" + (off < 0 ? "-" : "+") + Math.floor(abs / 60) + (abs % 60 === 0 ? "" : ":" + String(abs % 60).padStart(2, "0"));
  }

  // The reader's zone for a browser, which names zones differently from Windows. The Windows id is only used to pick
  // a label such as EST; the offsets always come from the browser's own zone.
  function forIana(iana) {
    const canon = name => { try { return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone; } catch (e) { return name; } };
    const mine = canon(iana);
    let match = zoneList.find(t => canon(t.iana) === mine);
    const year = yearOf(Date.now());
    const samples = [];
    for (let t = utc(year, 1, 1); t < utc(year + 1, 1, 1); t += 7 * DAY) samples.push(t);
    const changes = name => samples.some(t => offsetAt(name, t) !== offsetAt(name, samples[0]));
    // A zone with the same summer-time changes all year follows the same rules, such as Toronto and New York.
    if (!match && changes(mine)) {
      const inTable = TABLE.map(row => byId.get(row.split("|")[1]));
      match = inTable.concat(zoneList).find(t => samples.every(s => offsetAt(t.iana, s) === offsetAt(mine, s)));
    }
    return new Tz(match ? match.id : null, mine, match ? match.displayName : null);
  }

  // ---- Converter -------------------------------------------------------------------------------------------------

  function item(props) {
    return Object.assign({
      start: 0, length: 0, line: 0,
      a: null, b: null,            // b is null unless this is a range
      zoneA: null, zoneB: null, use: null,
      zoneFromNext: false,
      open: false,                 // the text doesn't say am or pm. minA and minB then hold the am reading; pm is 12 hours later
      at: false,                   // "at 7", so the bare number is a time
      borrowed: false,             // its timezone came from another line
      minA: 0, minB: 0,            // minutes after midnight, in the source zone
      isoUtc: null
    }, props);
  }
  const endOf = it => it.start + it.length;

  function resolveDate(d, today) {
    if (d.relative != null) return today + d.relative * DAY;
    if (d.weekday != null) return today + ((d.weekday - weekday(today) + 7) % 7) * DAY;
    if (d.year != null) return utc(d.year, d.month, d.day);
    // No year given: take whichever year puts the date closest to today.
    let best = null;
    for (let y = yearOf(today) - 1; y <= yearOf(today) + 1; y++) {
      if (d.day > daysInMonth(y, d.month)) continue;
      const c = utc(y, d.month, d.day);
      if (best == null || Math.abs(c - today) < Math.abs(best - today)) best = c;
    }
    return best == null ? today : best;
  }

  const Dow = n => "(?<dow" + n + ">mon|tues?|wed|thu(?:rs?)?|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)";
  const Mon = n => "(?<mon" + n + R`>jan(?:uary)?|feb(?:ruary)?|(?-i:M(?:ar(?:ch)?|AR(?:CH)?|ay|AY))|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
  const Year = n => R`(?:,?\s+(?<y` + n + R`>(?:19|20)\d\d)\b)?`;

  // JavaScript wants a different name for each group, so "d" in the C# pattern is d1, d2 and d3 here, and so on.
  const Dates = rx(
    R`(?<!\w)(?:` +
    R`(?<y1>\d{4})-(?<m>\d\d)-(?<d1>\d\d)(?:T(?=\d)|(?!\w))` +
    "|(?:" + Dow(1) + R`\b[.,]?\s+)?(?:` + Mon(1) + R`\b\.?\s+(?<d2>\d{1,2})(?:st|nd|rd|th)?(?![\w:])` + Year(2) +
        R`|(?<d3>\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?` + Mon(2) + R`\b\.?` + Year(3) +
        R`|(?<n1>\d{1,2})/(?<n2>\d{1,2})(?:/(?<y4>\d{4}|\d\d))?(?![\w/:]|\s*[ap]\.?m))` +
    "|" + Dow(2) + R`s?\b` +
    R`|(?<rel>today|tonight|tomorrow|yesterday)\b)`, true, "g");

  const Iso = rx(R`(?<!\w)(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?\s?(?:Z|([+-])(\d\d):?(\d\d))(?!\w)`, true, "g");

  function atomPattern(n) {
    const ap = R`[ap])(?:\.\s?m\b\.?|m(?:(?!\w)|(?=ish|[ECMP][SD]?T(?!\w))))`;
    return (R`(?:(?:12(?::00)?\s*)?(?<w#>noon|midday|midnight)(?!\w)` +
      R`|(?<mil#>\d{3,4})(?!\d)(?:\s*(?<mp#>` + ap + R`)?(?:\s*(?<hr#>hrs?|hours?)(?!\w))?` +
      R`|(?:(?<pre#>half|quarter)\s+(?<dir#>past|after|to|till)\s+)?` +
      R`(?:(?<h#>\d{1,2})(?!\d)|(?<hw#>one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?!\w)(?:(?:\s|-)+(?<wm#>fifteen|thirty|forty(?:\s|-)?five)(?!\w))?)` +
      R`(?:(?<sep#>[:.h])(?<m#>\d\d)(?!\d)(?::\d\d(?!\d))?|(?<hh#>h)(?!\w)|(?<oc#>\s*o['’]?\s?clock)(?!\w))?` +
      R`(?<ia#>-?ish(?!\w))?(?:\s*(?<ap#>` + ap + R`|(?<l#>[ap])(?!\w))?)` +
      R`(?<ib#>-?ish(?!\w))?(?:\s+(?:in\s+the\s+(?<pera#>morning|afternoon|evening)|at\s+(?<perb#>night))(?!\w))?`).replace(/#/g, n);
  }

  function zoneTail(n) {
    const z = k => "(?<z" + n + k + ">" + Zones.AfterTime + ")";
    const gap = R`(?:\s|` + MARK + ")*";
    // Unbracketed first: "(UTC-06:00) Central Time" starts with a bracket of its own.
    // The C# pattern ends in ")?". Here the group ends in an empty choice instead, because JavaScript throws away
    // what an optional group captured when it matched no text, and "in Chicago" is only looked at, not consumed.
    return "(?:,?" + gap + z("a") + "|" + gap + R`\(\s*` + z("b") + R`\s*\)|` + gap + R`\[\s*` + z("c") + R`\s*\]` +
      R`|\s*[-–—|/]\s*(?<z` + n + "d>" + Zones.Abbreviation + ")" +
      "|(?=" + gap + R`(?<=\s|` + MARK + R`)in\s+(?<zp` + n + ">" + Zones.PlaceNames + R`)(?!\w))|)`;
  }

  // Spaces may not cross a line break, or "8am\n- 9am" in a bulleted list would read as a range.
  const Times = rx((
    R`(?<![\w.:$#])(?<!\d[-–—])(?<!(?<!\w)(?:option|room|week|slot|day|suite|floor|step|phase|sprint|version|part|item|team|table|gate|question|chapter|page|section|line|row|seat|unit|ticket|issue|case|lot|level|grade|no|number|exhibit|ext|bus|route)\s)` + atomPattern("1") + "(?<enda>)" + zoneTail("1") +
    R`(?:(?<join>\s*[-–—~]\s*|\s+(?:to|until|till?|through|thru)\s+)` + atomPattern("2") + zoneTail("2") + ")?").replace(/\\s/g, R`[^\S\n]`), true, "gd");

  const YearBefore = rx(R`(?:(?<!\w)(?:q[1-4]|fy|h[12]|in|by|since|of|year|until|through|before|after|from|circa)|[-/])\s*$`, true);
  const Days = "mon|tue|wed|thu|fri|sat|sun";
  const AtBefore = rx(R`(?:(?<!\w)at|@)\s*(?:about\s+|around\s+)?$`, true);
  const AtAfter = rx(R`^\s*(?:$|\n|[.,;!?)](?!\d)|(?:today|tonight|tomorrow|on|sharp|this|next|(?:` + Days + R`)\w*)(?!\w))`, true);
  const Loose = rx(Zones.Standalone, true, "g");
  const Chain = rx(R`^\s*(?:[,;/&]|or|and)(?:\s*(?:or|and))?\s*$`, true);
  const OnlySpaces = rx(R`^[ \t]*$`, false), LabelGap = rx(R`^[ \t]*[:|\-–][ \t]*$`, false);

  // useZone overrides whatever the text says; fallbackZone only fills in when the text says nothing.
  // utcNow is in milliseconds, local is a Tz, and the result holds text, highlights, notes, converted and missingZone.
  function convert(text, utcNow, local, useZone, fallbackZone, use24Hour) {
    text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lineOf = new Array(text.length + 1);
    for (let i = 0, n = 0; i <= text.length; i++) { lineOf[i] = n; if (i < text.length && text[i] === "\n") n++; }

    const items = [];
    const masked = text.split("");   // consumed pieces become spaces, so positions still line up

    for (const m of text.matchAll(Iso)) {
      const it = readIso(m);
      if (it == null) continue;
      items.push(it);
      blank(masked, m.index, m[0].length);
    }

    const dates = [];
    for (const m of masked.join("").matchAll(Dates)) {
      const d = readDate(m);
      if (d == null) continue;
      dates.push(d);
      for (let i = m.index; i < m.index + m[0].length; i++) if (masked[i] !== "\n") masked[i] = MARK;
    }

    const work = masked.join("");
    for (let pos = 0; pos < work.length;) {
      Times.lastIndex = pos;
      const m = Times.exec(work);
      if (m == null) break;
      const it = readTime(m, local, text);
      if (it == null) { pos = m.indices.groups.enda[0]; continue; }
      items.push(it);
      pos = endOf(it);
    }
    items.sort((x, y) => x.start - y.start);
    for (const it of items) it.line = lineOf[it.start];
    for (const d of dates) d.line = lineOf[d.start];

    dropStrayNumbers(items, text);
    for (const it of items) if (it.isoUtc == null) blank(masked, it.start, it.length);
    assignZones(items, masked.join(""), text, lineOf, local, useZone, fallbackZone);
    resolveAmPm(items, text);

    return render(text, items, dates, utcNow, local, use24Hour);
  }

  function blank(chars, start, length) {
    for (let i = start; i < start + length; i++) if (chars[i] !== "\n") chars[i] = " ";
  }

  function readIso(m) {
    const year = +m[1], month = +m[2], day = +m[3], hour = +m[4], minute = +m[5];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59) return null;
    let off = 0;
    if (m[6]) {
      off = +m[7] * 60 + +m[8];
      if (m[6] === "-") off = -off;
    }
    return item({ start: m.index, length: m[0].length, isoUtc: utc(year, month, day) + (hour * 60 + minute - off) * MIN });
  }

  function readDate(m) {
    const g = m.groups;
    const d = { start: m.index, end: m.index + m[0].length, line: 0, year: null, month: null, day: null, weekday: null, relative: null };
    if (g.rel != null) {
      const r = g.rel.toLowerCase();
      d.relative = r === "tomorrow" ? 1 : r === "yesterday" ? -1 : 0;
      return d;
    }
    const year = g.y1 ?? g.y2 ?? g.y3 ?? g.y4, month = g.mon1 ?? g.mon2, day = g.d1 ?? g.d2 ?? g.d3, dow = g.dow1 ?? g.dow2;
    if (year != null) d.year = +year < 100 ? 2000 + +year : +year;
    if (month != null) {
      d.month = "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(month.slice(0, 3).toLowerCase()) / 3 + 1;
      d.day = +day;
    } else if (g.n1 != null) {
      const a = +g.n1, b = +g.n2;
      let dayFirst = settings.dayFirst;
      if (a > 12) dayFirst = true; else if (b > 12) dayFirst = false;
      d.month = dayFirst ? b : a; d.day = dayFirst ? a : b;
    } else if (g.m != null) { d.month = +g.m; d.day = +day; }
    else {
      d.weekday = "sunmontuewedthufrisat".indexOf(dow.slice(0, 3).toLowerCase()) / 3;
      return d;
    }
    if (d.month < 1 || d.month > 12 || d.day < 1 || d.day > daysInMonth(d.year ?? 2024, d.month)) return null;
    return d;
  }

  const Numbers = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve".split("|");

  function readAtom(g, n) {
    const get = name => g[name + n];
    const a = {
      hour: 0, minute: 0,
      ap: null,                    // "a", "p" or null
      hasMinutes: false, is24: false, bare: false, approx: false,
      loneLetter: false,           // too loose to be a time unless a timezone follows
      word: false,                 // "seven"
      midnight: false
    };
    if (get("w") != null) {
      a.midnight = get("w").toLowerCase() === "midnight";
      a.hour = 12; a.ap = a.midnight ? "a" : "p";
      return a;
    }
    if (get("mil") != null) {
      const v = +get("mil");
      a.hour = Math.floor(v / 100); a.minute = v % 100; a.hasMinutes = true;
      if (get("mp") == null) a.is24 = true;
      else if (a.hour < 1 || a.hour > 12) return null;
      else a.ap = get("mp").toLowerCase();
      return a.hour < 24 && a.minute < 60 ? a : null;
    }
    const h = get("h") ?? "";
    a.word = get("hw") != null;
    a.hour = a.word ? Numbers.indexOf(get("hw").toLowerCase()) + 1 : +h;
    a.approx = get("ia") != null || get("ib") != null;
    a.hasMinutes = get("m") != null;
    if (a.hasMinutes) a.minute = +get("m");
    a.loneLetter = get("l") != null;
    const ap = a.loneLetter ? get("l") : get("ap");
    if (ap != null) a.ap = ap.toLowerCase();
    const per = get("pera") ?? get("perb");
    if (per != null && a.ap == null && a.hour <= 12) {
      const p = per.toLowerCase();
      a.ap = p === "morning" || (p === "night" && (a.hour === 12 || a.hour < 5)) ? "a" : "p";
    }
    if (a.hour > 23 || a.minute > 59) return null;
    const sep = (get("sep") ?? "").toLowerCase();
    if (get("wm") != null) {
      const wm = get("wm").toLowerCase();
      a.minute = wm === "fifteen" ? 15 : wm === "thirty" ? 30 : 45;
      a.hasMinutes = true;
      a.loneLetter = a.loneLetter || a.ap == null;
    }
    if (get("pre") != null) {
      if (a.hasMinutes || a.hour < 1 || a.hour > 12) return null;
      const to = get("dir").toLowerCase()[0] === "t", half = get("pre").toLowerCase() === "half";
      a.minute = half ? 30 : to ? 45 : 15;
      a.hasMinutes = true;
      if (to) { if (a.hour === 12 && a.ap != null) a.ap = a.ap === "p" ? "a" : "p"; a.hour = (a.hour + 10) % 12 + 1; }
    }
    if (get("hh") != null || sep === "h") a.loneLetter = true;   // "2h" is usually a length of time
    if (sep === "." && a.ap == null) a.loneLetter = true;   // 2.50 is a number, 7.30 CST is a time
    if (a.hour > 12 || a.hour === 0) { a.is24 = true; a.ap = null; }
    if ((a.hasMinutes || get("hh") != null) && a.ap == null && h.length === 2 && h[0] === "0") a.is24 = true;
    a.bare = !a.hasMinutes && a.ap == null && get("oc") == null;
    if (a.bare && a.is24 && get("hh") == null) return null;
    return a;
  }

  function readTime(m, local, text) {
    const g = m.groups;
    const a = readAtom(g, "1");
    if (a == null) return null;
    const it = item({ start: m.index, length: m[0].length, a });
    const z1 = g.z1a ?? g.z1b ?? g.z1c ?? g.z1d ?? g.zp1, z2 = g.z2a ?? g.z2b ?? g.z2c ?? g.z2d ?? g.zp2;
    if (z1 != null) it.zoneA = parse(z1, local);

    if (g.join != null) {
      it.b = readAtom(g, "2");
      const join = g.join;
      const looseDash = join !== join.trim() && join.trim().length === 1;
      if (a.word && a.bare && it.b != null && !it.b.word) return null;   // "one - 3pm"
      // "3pm - 2 people" is not a range, but "9am-5" is.
      if (it.b != null && it.b.bare && !a.bare && z2 == null && looseDash) it.b = null;
      if (it.b == null) it.length = m.indices.groups.join[0] - m.index;
      else if (z2 != null) it.zoneB = parse(z2, local);
    }

    const hasZone = it.zoneA != null || it.zoneB != null;
    const military = g.mil1 != null || (it.b != null && g.mil2 != null);
    const loneLetter = a.loneLetter || (it.b != null && it.b.loneLetter);
    if (!hasZone && (military || loneLetter)) return null;   // "2026" or "section 3a"
    const at = AtBefore.test(text.substring(Math.max(0, it.start - 14), it.start));
    if (hasZone) {
      const z = z2 != null ? z2 : z1;
      const lower = z !== z.toUpperCase();
      const loose = it.b == null || it.b.bare || it.b.loneLetter || g.mil2 != null;
      // "7 cst" is a time, "5 pt" is a font size unless it says "at 5 pt".
      if ((a.bare || a.loneLetter || (military && a.ap == null)) && loose && lower && z.length < 3 && !at) return null;
      if (a.bare && it.b == null && g.zp1 != null && !at) return null;   // "3 in India"
      if (g.sep1 === "." && a.ap == null && z.length < 3 && !at) return null;   // "costs 3.50 ET"
      // "Q4 2026 CST" is a year
      if (g.mil1 != null && a.ap == null && g.hr1 == null && !at && a.hour >= 19 && a.hour <= 20 &&
          YearBefore.test(text.substring(Math.max(0, it.start - 12), it.start))) return null;
      if (g.mil1 != null && g.mil1.length === 3 && a.ap == null && it.b == null && (lower || z.length < 3)) return null;   // "500 CT scans"
    } else if (at && a.bare && it.b == null) it.at = AtAfter.test(text.substring(endOf(it)));
    return it;
  }

  function isStray(it) {
    return it.isoUtc == null && !it.at && it.a.bare && (it.b == null || it.b.bare) && it.zoneA == null && it.zoneB == null;
  }

  // A plain number counts as a time only when it leads into one: "9 or 10am", "8-10 or 1-3 CST".
  function dropStrayNumbers(items, text) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (!isStray(items[i])) continue;
      if (i + 1 < items.length && items[i + 1].isoUtc == null && chained(items[i], items[i + 1], text)) continue;
      items.splice(i, 1);
    }
  }

  function chained(a, b, text) { return Chain.test(text.substring(endOf(a), b.start)); }

  const zoneOf = it => it.zoneA ?? it.zoneB, zoneOfEnd = it => it.zoneB ?? it.zoneA;
  const findLast = (list, test) => { for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return list[i]; return null; };

  function assignZones(items, masked, text, lineOf, local, useZone, fallbackZone) {
    const loose = [];
    for (const m of masked.matchAll(Loose)) {
      const z = parse(m[0], local);
      if (z != null) loose.push({ index: m.index, length: m[0].length, zone: z });
    }

    // "CST 8am": the zone came first, so make it part of the time.
    for (const it of items) {
      if (it.isoUtc != null || it.zoneA != null || it.zoneB != null) continue;
      for (const l of loose) {
        const end = l.index + l.length;
        if (end > it.start) continue;
        const between = text.substring(end, it.start);
        if (!OnlySpaces.test(between) && !(LabelGap.test(between) && lineStart(text, l.index))) continue;   // "CST: 8am"
        it.zoneA = l.zone;
        it.length += it.start - l.index;
        it.start = l.index;
      }
    }

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.isoUtc != null) continue;
      let z = zoneOf(it);
      if (z == null) {
        const next = items.slice(i + 1).find(o => o.line === it.line && zoneOf(o) != null);
        const prev = findLast(items.slice(0, i), o => o.line === it.line && zoneOf(o) != null);
        if (next != null) { z = zoneOf(next); it.zoneFromNext = true; }
        else if (prev != null) z = zoneOfEnd(prev);
        else {
          const sameLine = loose.find(l => lineOf[l.index] === it.line);
          z = sameLine ? sameLine.zone : null;
          it.borrowed = z == null;
          z = z ?? (loose.length > 0 ? loose[0].zone : null)
            ?? findLast(items.slice(0, i).map(zoneOfEnd), o => o != null)
            ?? items.slice(i + 1).map(zoneOf).find(o => o != null)
            ?? fallbackZone ?? null;
          if (z === (fallbackZone ?? null)) it.borrowed = false;
        }
      }
      it.use = useZone ?? disambiguate(z, text);
      it.zoneA = useZone != null ? null : disambiguate(it.zoneA, text);
      it.zoneB = useZone != null ? null : disambiguate(it.zoneB, text);
      if (useZone != null) it.borrowed = false;
    }
  }

  function lineStart(text, i) {
    while (i > 0 && " \t*-•·".includes(text[i - 1])) i--;
    return i === 0 || text[i - 1] === "\n";
  }

  function minutes(a, ap) {
    const h = a.is24 ? a.hour : ap === "p" ? a.hour % 12 + 12 : a.hour % 12;
    return h * 60 + a.minute;
  }

  const flip = mins => (mins + 720) % 1440;

  // Fills in am/pm where the text implies it, and marks the rest as open. Runs backwards because "9 or 10am" borrows from what follows.
  function resolveAmPm(items, text) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.isoUtc != null) continue;
      const a = it.a, b = it.b;
      const aKnown = a.ap != null || a.is24, bKnown = b != null && (b.ap != null || b.is24);

      if (!aKnown && !bKnown) {
        const next = i + 1 < items.length ? items[i + 1] : null;
        const last = b ?? a;
        let end = -1;
        if (next != null && next.isoUtc == null && !next.open && chained(it, next, text)) {
          if (b == null && it.zoneA != null && next.zoneA != null) {   // "7 ET / 6pm CT" is one moment, so the halves of the day must match
            const january = utc(2026, 1, 15);
            const same = (next.minA + (zoneOffset(it.zoneA, january) - zoneOffset(next.zoneA, january)) + 2880) % 1440;
            if (same % 720 === minutes(a, "a") % 720) { it.minA = same; continue; }
          }
          end = minutes(last, next.minA >= 720 ? "p" : "a");
          if (end >= next.minA) end = flip(end);
        }
        if (end < 0) {
          it.open = true;
          it.minA = minutes(a, "a");
          if (b != null) { it.minB = minutes(b, "a"); if (it.minB <= it.minA) it.minB += 720; }
          continue;
        }
        if (b == null) { it.minA = end; continue; }
        it.minB = end;
        it.minA = minutes(a, end >= 720 ? "p" : "a");
        if (it.minA >= it.minB) it.minA = flip(it.minA);
        continue;
      }

      if (b == null) { it.minA = minutes(a, a.ap); continue; }
      if (aKnown && bKnown) { it.minA = minutes(a, a.ap); it.minB = minutes(b, b.ap); }
      else if (bKnown) {
        it.minB = minutes(b, b.ap);
        if (b.is24) it.minA = a.hour * 60 + a.minute;
        else { it.minA = minutes(a, b.ap); if (it.minA >= it.minB) it.minA = flip(it.minA); }
      } else {
        it.minA = minutes(a, a.ap);
        if (a.is24) it.minB = b.hour * 60 + b.minute;
        else { it.minB = minutes(b, a.ap); if (it.minB <= it.minA) it.minB = flip(it.minB); }
      }
    }
  }

  function dateFor(it, items, dates) {
    const here = dates.filter(d => d.line === it.line);
    if (here.length > 0) {
      // "Friday 8am, Monday 9am" versus "8am Friday, 9am Monday": the line's first entry tells which.
      const dateFirst = here[0].start < items.find(o => o.line === it.line).start;
      const before = findLast(here, d => d.start < it.start), after = here.find(d => d.start >= it.start) ?? null;
      return dateFirst ? before ?? after : after ?? before;
    }
    return findLast(dates, d => d.line < it.line);   // a heading such as "Friday:"
  }

  function format(t, withMinutes, suffix, use24) {
    const d = new Date(t), h = d.getUTCHours(), m = d.getUTCMinutes(), mm = String(m).padStart(2, "0");
    if (use24) return String(h).padStart(2, "0") + ":" + mm;
    const s = (h % 12 || 12) + (withMinutes || m !== 0 ? ":" + mm : "");
    return suffix ? s + (h < 12 ? "am" : "pm") : s;
  }

  function render(text, items, dates, utcNow, local, use24) {
    const r = { text: "", highlights: [], notes: [], converted: 0, missingZone: false };
    const marks = [], relevant = new Set(dates.map(d => d.line));
    let sb = "", pos = 0;
    for (const it of items) {
      relevant.add(it.line);
      if (it.isoUtc == null && it.use == null) { r.missingZone = true; continue; }
      sb += text.substring(pos, it.start);
      // "3pm Friday CST" is replaced as a whole, so the day has to be put back.
      const inside = dates.filter(d => d.start >= it.start && d.end <= endOf(it)).map(d => " " + text.substring(d.start, d.end)).join("");
      const s = it.isoUtc != null ? renderIso(it, local, use24) : renderItem(it, items, dates, utcNow, local, use24, r, inside);
      marks.push({ start: sb.length, length: s.length });
      sb += s;
      pos = endOf(it);
      r.converted++;
    }
    sb += text.substring(pos);

    // Drop blank lines, and in a long selection keep only the lines that matter.
    const trim = sb.length > 600;
    let shown = "", start = 0, line = 0;
    for (const l of sb.split("\n")) {
      if (l.trim().length > 0 && (!trim || relevant.has(line))) {
        if (shown.length > 0) shown += "\n";
        const lead = l.length - l.trimStart().length;
        const shift = shown.length - start - lead;
        for (const m of marks) if (m.start >= start && m.start < start + l.length) r.highlights.push({ start: m.start + shift, length: m.length });
        shown += l.trim();
      }
      start += l.length + 1;
      line++;
    }
    r.text = shown;
    return r;
  }

  function renderIso(it, local, use24) {
    const t = it.isoUtc + local.offsetUtc(it.isoUtc) * MIN, d = new Date(t);
    return ddd(t) + " " + MONTH_NAMES[d.getUTCMonth()] + " " + d.getUTCDate() + ", " + format(t, false, true, use24) + " " + label(local, it.isoUtc);
  }

  const toUtc = (wall, z) => wall - zoneOffset(z, wall) * MIN;
  const toLocal = (utcMs, local) => utcMs + local.offsetUtc(utcMs) * MIN;

  function dayNote(shift, token, t) {
    if (shift === 0) return "";
    return (shift > 0 ? " (next day" : " (previous day") + (token == null ? "" : ", " + ddd(t)) + ")";
  }

  // The converted time or range. "add" is 720 for the pm reading of a time that didn't say.
  function clock(it, day, add, za, zb, local, use24, spellOut) {
    const suffix = !it.open || spellOut;
    const a = toLocal(toUtc(day + (it.minA + add) * MIN, za), local);
    let s;
    if (it.b == null) s = format(a, it.a.hasMinutes, suffix, use24);
    else {
      const b = toLocal(toUtc(day + (it.minB + add + (it.minB <= it.minA ? 1440 : 0)) * MIN, zb), local);
      const sameHalf = hourOf(a) < 12 === hourOf(b) < 12 && dateOf(a) === dateOf(b);
      s = format(a, it.a.hasMinutes, suffix && !sameHalf, use24) + "-" + format(b, it.b.hasMinutes, suffix, use24);
    }
    return { text: (it.a.approx || (it.b != null && it.b.approx) ? "~" : "") + s, a };
  }

  function renderItem(it, items, dates, utcNow, local, use24, r, inside) {
    const za = it.zoneA ?? it.use, zb = it.zoneB ?? it.use;
    const today = dateOf(utcNow + (za.tz == null ? za.fixed : za.tz.offsetUtc(utcNow)) * MIN);
    const token = dateFor(it, items, dates);
    const day = token == null ? today : resolveDate(token, today);

    if (it.a.midnight && it.b == null && token != null) {
      // "Due midnight Friday" means the end of Friday
      it.minA = 1440;
      addNote(r, "Midnight was read as the end of " + DAY_NAMES[weekday(day)] + ".");
    }
    const wall = day + it.minA * MIN;
    const first = clock(it, day, 0, za, zb, local, use24, false), a = first.a;
    let s = first.text;
    const zoneLabel = it.zoneFromNext ? "" : " " + label(local, toUtc(wall, za));
    const shift = (dateOf(a) - day) / DAY;
    if (it.a.midnight && it.minA === 1440) s += zoneLabel + " (" + ddd(a) + ")";   // "Due 1am EST (Sat)"
    else if (!it.open) s += zoneLabel + inside + dayNote(shift, token, a);
    else {
      const second = clock(it, day, 720, za, zb, local, use24, false);
      const laterShift = (dateOf(second.a) - day) / DAY;
      // The answer is the same for am and pm, so leave it off as the sender did. The exceptions are a
      // 24-hour clock, and a named day that would be a different day for one of the two.
      if (s === second.text && (shift === laterShift || token == null)) s += zoneLabel + inside + (shift === laterShift ? dayNote(shift, token, a) : "");
      else {
        const pmFirst = shift !== 0 && laterShift === 0;   // lead with the one on the day that was named
        const other = clock(it, day, pmFirst ? 0 : 720, za, zb, local, use24, true);
        const main = clock(it, day, pmFirst ? 720 : 0, za, zb, local, use24, true);
        s = main.text + zoneLabel + inside + dayNote(pmFirst ? laterShift : shift, token, main.a) +
          ", or " + (shift === laterShift || token == null ? "" : ddd(other.a) + " ") + other.text +
          " if they meant " + format(wall + (pmFirst ? 0 : 720) * MIN, it.a.hasMinutes, true, false);
      }
    }

    // .NET also asks whether the zone has summer time at all. Every zone with a D in the table does.
    if (za.tz != null && za.saysDaylight != null) {
      const dst = za.tz.isDstWall(wall);
      if (dst !== za.saysDaylight)
        addNote(r, "\"" + za.written + "\" was read as local time there. Daylight time is " + (dst ? "" : "not ") + "in effect on that date." +
          (za.tz.id === "Mountain Standard Time" && dst ? " If they meant Arizona, which stays on MST all year, it's an hour earlier." : ""));
    }
    if (za.note != null) addNote(r, za.note);
    if (it.borrowed) addNote(r, "Times with no timezone of their own were read as " + za.written.trim() + ", from elsewhere in the text.");
    if (za.tz == null && za.fixed === 0 && za.written.trim().toUpperCase() === "GMT" && byId.get("GMT Standard Time").isDstWall(wall))
      addNote(r, "GMT was read as UTC. The UK is on BST (GMT+1) on that date, so if they meant UK time, choose London under Read as.");
    return s;
  }

  function addNote(r, note) { if (!r.notes.includes(note)) r.notes.push(note); }

  return {
    convert,
    settings,
    zones: zoneList,                       // every Windows zone, as { id, iana, displayName }
    zoneById: id => byId.get(id) || null,
    fromId,                                // a source zone for convert(), as in "read these times as Pacific"
    forIana,
    label,
    lists: { TABLE, PLACES, ALIASES, AMBIGUOUS }
  };
});
