/*
 * PAL view page. It reads the view model embedded in this page (pal-view/1: the target's level and the levels below
 * it) and draws three panes: the outline of the current level, a diagram of the focus laid out in columns by rule,
 * and the details of the focus. It fetches nothing and computes no fact: every label, state, reason and command is
 * the model's. The pure functions (the column layout, the fold at 40 boxes, label wrapping, the search, the what-if
 * colouring, the outline) are on PalView for the tests; the page itself starts only where there is a document.
 */
(function (global) {
  "use strict";

  /* ------------------------------------------------------------------------------------------------------------ */
  /* The model as the page reads it.                                                                               */

  /** The levels, from the packed data: each value shared in `table` written back in its place. */
  function unpack(data) {
    var table = data.table || [];
    var made = new Array(table.length);
    var done = new Array(table.length);
    function read(one) {
      if (Array.isArray(one)) return one.map(read);
      if (one && typeof one === "object") {
        var keys = Object.keys(one);
        if (keys.length === 1 && keys[0] === "$") {
          var at = one.$;
          if (!done[at]) { done[at] = true; made[at] = read(table[at]); }
          return made[at];
        }
        var out = {};
        for (var i = 0; i < keys.length; i++) out[keys[i]] = read(one[keys[i]]);
        return out;
      }
      return one;
    }
    return read(data.levels);
  }

  /** A state's fixed form: each number written N. */
  function stateForm(state) { return String(state).replace(/\b\d+\b/g, "N"); }

  /** A state's colour in this page's view (red, yellow, dim), or null. */
  function colourOf(colours, state) { return colours[stateForm(state)] || colours[state] || null; }

  /** The strongest colour of states: red over yellow over dim. */
  function strongest(colours, states) {
    var seen = {};
    for (var i = 0; i < states.length; i++) { var c = colourOf(colours, states[i]); if (c) seen[c] = true; }
    return seen.red ? "red" : seen.yellow ? "yellow" : seen.dim ? "dim" : null;
  }

  function nodeMap(level) {
    if (!level._nodes) { level._nodes = new Map(); level.nodes.forEach(function (node) { level._nodes.set(node.id, node); }); }
    return level._nodes;
  }
  function groupMap(level) {
    if (!level._groups) { level._groups = new Map(); level.groups.forEach(function (group) { level._groups.set(group.id, group); }); }
    return level._groups;
  }
  var linkKey = function (link) { return link.from + "\u0000" + link.to + "\u0000" + link.kind; };

  /* ------------------------------------------------------------------------------------------------------------ */
  /* The what-if: the rows one intent's own level holds, and the states each adds.                                */

  /**
   * What a what-if colours: per node the states its rows add and the rows themselves, per link the states and the
   * row's reason. `rows`: the what-if level's `whatIf`.
   */
  function whatIfMarks(rows) {
    var nodes = new Map();
    var links = new Map();
    (rows || []).forEach(function (row) {
      var mark = nodes.get(row.node) || { adds: [], rows: [] };
      row.adds.forEach(function (state) { if (mark.adds.indexOf(state) < 0) mark.adds.push(state); });
      mark.rows.push(row);
      nodes.set(row.node, mark);
      if (row.link) links.set(linkKey(row.link), { adds: row.linkAdds.slice(), reason: row.reason, row: row });
    });
    return { nodes: nodes, links: links };
  }

  /** A node's states now in its level: those its level's own what-if adds taken away. */
  function statesNow(node, level) {
    if (!level.whatIf) return node.states;
    if (!level._own) level._own = whatIfMarks(level.whatIf);
    var mark = level._own.nodes.get(node.id);
    if (!mark) return node.states;
    return node.states.filter(function (state) { return mark.adds.indexOf(state) < 0; });
  }

  /** The states a node shows: now, and with an active what-if the states its rows add (each said in words). */
  function shownStates(node, level, active) {
    var now = statesNow(node, level);
    if (!active) return now;
    var mark = active.marks.nodes.get(node.id);
    if (!mark) return now;
    var out = now.slice();
    mark.adds.forEach(function (state) { if (out.indexOf(state) < 0) out.push(state); });
    return out;
  }

  /** A link's states and reason as shown: now, or with an active what-if its row's. */
  function shownLink(edge, level, active) {
    var states = edge.states;
    var reason = edge.reason;
    if (level.whatIf) {
      if (!level._own) level._own = whatIfMarks(level.whatIf);
      var own = level._own.links.get(linkKey(edge));
      if (own) {
        states = states.filter(function (state) { return own.adds.indexOf(state) < 0; });
        if (!states.length) reason = null;
      }
    }
    if (active) {
      var mark = active.marks.links.get(linkKey(edge));
      if (mark) {
        states = states.slice();
        ["needs review"].concat(mark.adds).forEach(function (state) { if (states.indexOf(state) < 0) states.push(state); });
        reason = mark.reason;
      }
    }
    return { states: states, reason: reason };
  }

  /* ------------------------------------------------------------------------------------------------------------ */
  /* Labels: measured, wrapped by rule, never wider than their box.                                               */

  /** A width rule for tests and for a browser with no canvas: a generous width per character, by kind of text. */
  function charMeasure(text, cls) {
    var size = cls === "name" ? 13 : cls === "link" ? 10.5 : 11.5;
    var factor = cls === "name" || cls === "st-red" || cls === "st-yellow" || cls === "heading" ? 0.64 : 0.6;
    return String(text).length * size * factor;
  }

  /**
   * A path shortened in the middle to fit: its last part kept whole when it fits after `…/`, as much of its start as
   * fits before that; a name with no `/` keeps its start and end.
   */
  function shortenMiddle(text, max, measure, cls) {
    if (measure(text, cls) <= max) return text;
    var slash = text.lastIndexOf("/");
    var tail = slash >= 0 ? text.slice(slash) : "";
    if (tail && measure("\u2026" + tail, cls) <= max) {
      var head = text.slice(0, slash);
      for (var n = head.length; n > 0; n--) {
        var tried = head.slice(0, n) + "\u2026" + tail;
        if (measure(tried, cls) <= max) return tried;
      }
      return "\u2026" + tail;
    }
    /* No whole last part fits: keep both ends of the text. */
    for (var keep = text.length - 1; keep > 1; keep--) {
      var front = Math.ceil(keep / 2);
      var back = keep - front;
      var both = text.slice(0, front) + "\u2026" + (back ? text.slice(text.length - back) : "");
      if (measure(both, cls) <= max) return both;
    }
    return "\u2026";
  }

  /**
   * Text as lines no wider than `max`: broken at spaces, then after `_`, `/`, `.`, `:` or `-` inside a long word,
   * then between characters when a piece alone is still too wide.
   */
  function wrapText(text, max, measure, cls) {
    var tokens = [];
    String(text).split(" ").forEach(function (word, index) {
      var parts = measure(word, cls) <= max ? [word] : word.split(/(?<=[_/.:-])/);
      parts.forEach(function (part, at) {
        var space = index > 0 && at === 0;
        while (measure(part, cls) > max && part.length > 1) {
          var n = part.length - 1;
          while (n > 1 && measure(part.slice(0, n), cls) > max) n--;
          tokens.push({ text: part.slice(0, n), space: space });
          part = part.slice(n);
          space = false;
        }
        tokens.push({ text: part, space: space });
      });
    });
    var lines = [];
    var line = "";
    tokens.forEach(function (token) {
      var next = line ? line + (token.space ? " " : "") + token.text : token.text;
      if (line && measure(next, cls) > max) { lines.push(line); line = token.text; } else line = next;
    });
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  /** A node's facts in a few words, as the diagram's boxes show them. */
  function factsLine(node) {
    var f = node.facts || {};
    var n = function (key, one, many) { return f[key] === undefined ? "" : f[key] + " " + (f[key] === 1 ? one : many || one + "s"); };
    if (node.kind === "part" || node.kind === "folder") return n("files", "file");
    if (node.kind === "source") return n("files", "code file");
    if (node.kind === "file") return n("lines", "line");
    if (node.kind === "symbol" && f.callers !== undefined) return "callers " + f.callers + " \u00b7 callees " + f.callees;
    return "";
  }

  /**
   * A box's lines, each a list of segments: the name first (a path shortened in the middle, a slug or name wrapped),
   * then the facts, then every state in words with its colour, then the count of pinned notes. `prefix`: a folder the
   * column heading names already, left off a path.
   */
  function boxLines(node, states, width, measure, colours, prefix) {
    var lines = [];
    var label = node.label;
    if (prefix && label.indexOf(prefix) === 0 && label.length > prefix.length) label = label.slice(prefix.length);
    /* The storyboard's order: a feature's place in its story, numbered. */
    if (typeof node.order === "number" && node.storyLevel !== "decision") label = node.order + " " + label;
    var cut = label.indexOf("::");
    if (cut > 0) {
      wrapText(label.slice(cut + 2), width, measure, "name").forEach(function (text) { lines.push([{ text: text, cls: "name" }]); });
      lines.push([{ text: shortenMiddle(label.slice(0, cut), width, measure, "sub"), cls: "sub" }]);
    } else if (label.indexOf("/") >= 0 && label.indexOf(" ") < 0) {
      lines.push([{ text: shortenMiddle(label, width, measure, "name"), cls: "name" }]);
    } else {
      wrapText(label, width, measure, "name").forEach(function (text) { lines.push([{ text: text, cls: "name" }]); });
    }
    var facts = factsLine(node);
    if (facts) wrapText(facts, width, measure, "facts").forEach(function (text) { lines.push([{ text: text, cls: "facts" }]); });
    var items = states.map(function (state) { var c = colourOf(colours, state); return { text: state, cls: c ? "st-" + c : "st" }; });
    var notes = (node.notes || []).length;
    if (notes) items.push({ text: notes + (notes === 1 ? " pinned note" : " pinned notes"), cls: "st" });
    var line = [];
    var used = 0;
    var sep = measure(" \u00b7 ", "st");
    items.forEach(function (item) {
      var w = measure(item.text, item.cls);
      if (w > width) {
        if (line.length) { lines.push(line); line = []; used = 0; }
        wrapText(item.text, width, measure, item.cls).forEach(function (text) { lines.push([{ text: text, cls: item.cls }]); });
        return;
      }
      if (line.length && used + sep + w > width) { lines.push(line); line = []; used = 0; }
      if (line.length) { line.push({ text: " \u00b7 ", cls: "st" }); used += sep; }
      line.push(item);
      used += w;
    });
    if (line.length) lines.push(line);
    return lines;
  }

  /* ------------------------------------------------------------------------------------------------------------ */
  /* Pictures and their layout, by rule.                                                                           */

  var MAX_BOXES = 40;

  /** At most 40 boxes in a column: past that, the first 39 and one box that folds the rest. */
  function foldColumn(ids, max) {
    max = max || MAX_BOXES;
    if (ids.length <= max) return { shown: ids.slice(), hidden: [] };
    return { shown: ids.slice(0, max - 1), hidden: ids.slice(max - 1) };
  }

  /**
   * The picture of a node with no level of its own: what links to it on one side and what it links to on the other,
   * as the view's `around` says; a node linked both ways stands on the left.
   */
  function aroundPicture(level, focus) {
    var around = level.around;
    var nodes = nodeMap(level);
    var placed = new Set([focus]);
    var side = function (spec) {
      var ids = [];
      level.edges.forEach(function (edge) {
        var self = spec.end === "from" ? edge.from : edge.to;
        var other = spec.end === "from" ? edge.to : edge.from;
        if (self === focus && other !== focus && nodes.has(other) && !placed.has(other)) { placed.add(other); ids.push(other); }
      });
      return ids;
    };
    var left = side(around.left);
    var right = side(around.right);
    var order = function (a, b) { return level.nodes.indexOf(nodes.get(a)) - level.nodes.indexOf(nodes.get(b)); };
    left.sort(order); right.sort(order);
    return { centre: focus, columns: [
      { side: "left", heading: around.left.heading, nodes: left },
      { side: "centre", heading: "", nodes: [focus] },
      { side: "right", heading: around.right.heading, nodes: right },
    ].filter(function (column) { return column.nodes.length; }) };
  }

  /**
   * What the diagram draws for a focus in a level: the level's own picture when the focus is its centre, else the
   * picture of the focus's own level when the page holds it (the level its `open` command prints), else the focus's
   * links in this level. `levels`: the page's levels by command.
   */
  function pictureFor(level, focus, levels) {
    if (!focus) return { picture: level.picture, level: level };
    if (level.picture.centre === focus) return { picture: level.picture, level: level };
    var node = nodeMap(level).get(focus);
    var own = node && levels.get(node.open);
    if (own && own !== level && own.picture.centre === focus) return { picture: own.picture, level: own };
    return { picture: aroundPicture(level, focus), level: level };
  }

  var SIZE = { side: 250, centre: 290, below: 230, pad: 8, gap: 10, head: 24, margin: 24, rowGap: 64, belowGap: 44 };
  var HEIGHT = { name: 17, other: 15 };

  /** A link's label: its kind, its count where one counts, and its states in words. */
  function linkLabel(edge, states, name) {
    /* A flow's call says where it is written: the file's name and the line (the whole place on hover and in details). */
    if (name === "flow" && edge.kind === "calls" && edge.place) {
      var at = String(edge.place).slice(String(edge.place).lastIndexOf("/") + 1);
      return at + (edge.count > 1 ? " \u00d7" + edge.count : "") + (states.length ? " \u00b7 " + states.join(", ") : "");
    }
    var counted = edge.kind === "uses" || edge.kind === "calls" || edge.kind === "typed" || edge.count > 1;
    return edge.kind + (counted ? " " + edge.count : "") + (states.length ? " \u00b7 " + states.join(", ") : "");
  }

  /**
   * The diagram of a picture, by rule: the left columns stacked in a band on the left, the centre columns side by
   * side, the right columns stacked on the right, the below columns in a row under them (four to a row). In a
   * column, boxes follow the model's order, at most 40 (the rest folded into one box). Each box is as tall as its
   * lines. Links between the centre and the side bands are drawn whole; the centre's links to a below column are one
   * link to its heading with their kinds and counts; the other links are drawn when few (30 or fewer) or else when one
   * of their ends is selected. A link is straight or one curve between box edges.
   */
  function layoutPicture(picture, level, options) {
    var measure = options.measure || charMeasure;
    var colours = options.colours || {};
    var statesOf = options.states || function (node) { return node.states; };
    var linkOf = options.link || function (edge) { return { states: edge.states, reason: edge.reason }; };
    var nodes = nodeMap(level);
    var groups = groupMap(level);
    var boxes = [];
    var byId = new Map();
    var headings = [];
    var cols = picture.columns.map(function (column, index) {
      var ids = column.nodes.filter(function (id) { return nodes.has(id); });
      var fold = foldColumn(ids, options.max);
      return { index: index, side: column.side, heading: column.heading, group: column.group || null, fold: fold, all: ids };
    });
    var widthOf = function (side) { return side === "centre" ? (picture.centre ? SIZE.centre : SIZE.side) : side === "below" ? SIZE.below : SIZE.side; };
    var prefixOf = function (col) { return /\/$/.test(col.heading) ? col.heading : ""; };
    /* Box sizes. */
    cols.forEach(function (col) {
      var width = widthOf(col.side);
      col.width = width;
      col.boxes = col.fold.shown.map(function (id, row) {
        var node = nodes.get(id);
        var states = statesOf(node, level);
        var lines = boxLines(node, states, width - 2 * SIZE.pad, measure, colours, prefixOf(col));
        var height = 2 * SIZE.pad + lines.reduce(function (sum, line) { return sum + (line[0].cls === "name" ? HEIGHT.name : HEIGHT.other); }, 0);
        var box = { id: id, column: col.index, side: col.side, width: width, height: height, lines: lines, states: states, colour: strongest(colours, states),
          centre: id === picture.centre, row: row, x: 0, y: 0 };
        byId.set(id, box);
        return box;
      });
      if (col.fold.hidden.length) {
        var text = "\u2026 " + col.fold.hidden.length + " more";
        var lines = [[{ text: text, cls: "name" }], [{ text: "listed in the outline", cls: "facts" }]];
        col.boxes.push({ id: null, fold: col.fold.hidden.slice(), column: col.index, side: col.side, width: width, height: 2 * SIZE.pad + HEIGHT.name + HEIGHT.other,
          lines: lines, states: [], colour: null, centre: false, x: 0, y: 0 });
      }
    });
    var left = cols.filter(function (col) { return col.side === "left"; });
    var centre = cols.filter(function (col) { return col.side === "centre"; });
    var right = cols.filter(function (col) { return col.side === "right"; });
    var below = cols.filter(function (col) { return col.side === "below"; });
    var bandHeight = function (band) { return band.reduce(function (sum, col) { return sum + col.height; }, 0) + Math.max(0, band.length - 1) * 18; };
    /* Labels decide the gutters: each link label sits in the gutter beside its box. */
    var edges = level.edges.filter(function (edge) { return byId.has(edge.from) && byId.has(edge.to); });
    var shown = edges.map(function (edge) { var s = linkOf(edge, level); return { edge: edge, states: s.states, reason: s.reason, label: linkLabel(edge, s.states, level.name) }; });
    /* The centre's links to each below column, summed: drawn as one link to the column, its label under the heading. */
    var buses = new Map();
    if (picture.centre) shown.forEach(function (one) {
      var a = byId.get(one.edge.from), b = byId.get(one.edge.to);
      if (a === b || !(a.centre || b.centre)) return;
      var other = a.centre ? b : a;
      if (other.side !== "below") return;
      var bus = buses.get(other.column) || { column: other.column, kinds: {}, states: [], links: [] };
      bus.kinds[one.edge.kind] = (bus.kinds[one.edge.kind] || 0) + 1;
      one.states.forEach(function (state) { if (bus.states.indexOf(state) < 0) bus.states.push(state); });
      bus.links.push(one);
      buses.set(other.column, bus);
    });
    buses.forEach(function (bus) {
      bus.label = Object.keys(bus.kinds).sort().map(function (kind) { return kind + " " + bus.kinds[kind]; }).join(", ") + (bus.states.length ? " \u00b7 " + bus.states.join(", ") : "");
      bus.colour = strongest(colours, bus.states);
    });
    /* Headings wrap to their column (never cut); a below column's heading block is as tall as the tallest in its row. */
    cols.forEach(function (col) {
      var text = col.heading ? col.heading + (col.all.length > 1 ? " (" + col.all.length + ")" : "") : "";
      col.headLines = text ? wrapText(text, col.width, measure, "heading") : [];
      var bus = buses.get(col.index);
      col.busLines = bus ? wrapText(bus.label, col.width, measure, "link") : [];
      col.head = col.headLines.length || col.busLines.length ? col.headLines.length * 15 + col.busLines.length * 14 + 8 : 0;
    });
    var belowHead = cols.filter(function (col) { return col.side === "below"; }).reduce(function (most, col) { return Math.max(most, col.head); }, 0);
    cols.forEach(function (col) {
      if (col.side === "below") col.head = belowHead;
      col.height = col.head + col.boxes.reduce(function (sum, box) { return sum + box.height; }, 0) + Math.max(0, col.boxes.length - 1) * SIZE.gap;
    });
    /* The widest label of the links between two bands (the centre's column counts as the band "centre"). */
    var labelWidth = function (one, other) {
      var widest = 0;
      shown.forEach(function (link) {
        var a = byId.get(link.edge.from), b = byId.get(link.edge.to);
        if ((a.side === one && b.side === other) || (a.side === other && b.side === one)) widest = Math.max(widest, measure(link.label, "link"));
      });
      return widest;
    };
    var gutter = function (one, other) { return Math.max(96, Math.ceil(labelWidth(one, other)) + 44); };
    var x = SIZE.margin;
    var top = SIZE.margin;
    /* The centre of a picture needs no heading: it is the node the picture is about. */
    cols.forEach(function (col) { if (col.side === "centre" && picture.centre) { col.height -= col.head; col.head = 0; col.headLines = []; col.heading = ""; } });
    var rowHeight = Math.max(bandHeight(left), bandHeight(right), centre.reduce(function (most, col) { return Math.max(most, col.height); }, 0));
    var place = function (col, cx, cy) {
      col.x = cx; col.y = cy;
      var y = cy + col.head;
      col.boxes.forEach(function (box) { box.x = cx; box.y = y; y += box.height + SIZE.gap; });
      if (col.head) {
        var bus = buses.get(col.index);
        var lines = col.headLines.map(function (text) { return { text: text, cls: "heading" }; })
          .concat(col.busLines.map(function (text) { return { text: text, cls: "bus" + (bus.colour === "red" || bus.colour === "yellow" ? " " + bus.colour : "") }; }));
        headings.push({ text: col.heading, lines: lines, x: cx, y: cy, width: col.width, group: col.group, column: col.index });
      }
    };
    /* Beside a centre, a band stands level with it; with no centre (an overview), every band starts at the top. */
    var stack = function (band, bx) {
      var y = picture.centre ? top + (rowHeight - bandHeight(band)) / 2 : top;
      band.forEach(function (col) { place(col, bx, y); y += col.height + 18; });
    };
    if (left.length) { stack(left, x); x += SIZE.side + gutter("left", centre.length ? "centre" : "right"); }
    var between = picture.centre ? 0 : centreGutter(shown, byId, measure);
    centre.forEach(function (col, index) {
      place(col, x, top + (rowHeight - col.height) / 2);
      x += col.width + (index < centre.length - 1 ? between : 0);
    });
    if (centre.length && right.length) x += gutter("right", "centre");
    if (right.length) { stack(right, x); x += SIZE.side; }
    var width = Math.max(x, SIZE.margin + SIZE.side) + SIZE.margin;
    /* The below row: one row, in the picture's order, so the centre's links to it cross no box. */
    var y = top + rowHeight + (below.length ? SIZE.rowGap : 0);
    var bottom = top + rowHeight;
    var bx = SIZE.margin;
    /* Between two below columns, room for the labels of the links that join them. */
    var gapAfter = function (col, next) {
      var widest = 0;
      if (next) shown.forEach(function (one) {
        var a = byId.get(one.edge.from), b = byId.get(one.edge.to);
        if ((a.column === col.index && b.column === next.index) || (a.column === next.index && b.column === col.index)) widest = Math.max(widest, measure(one.label, "link"));
      });
      return Math.max(SIZE.belowGap, Math.ceil(widest) + 28);
    };
    below.forEach(function (col, index) {
      place(col, bx, y);
      bottom = Math.max(bottom, y + col.height);
      bx += col.width + (index < below.length - 1 ? gapAfter(col, below[index + 1]) : 0);
    });
    if (below.length) width = Math.max(width, bx + SIZE.margin);
    var height = bottom + SIZE.margin;
    /* Links. */
    var links = [];
    var arcs = { above: 0, below: 0 };
    var centreBox = picture.centre ? byId.get(picture.centre) : null;
    var demand = [];
    shown.forEach(function (one) {
      var a = byId.get(one.edge.from), b = byId.get(one.edge.to);
      var colour = strongest(colours, one.states);
      var link = { from: one.edge.from, to: one.edge.to, kind: one.edge.kind, count: one.edge.count, place: one.edge.place, states: one.states, reason: one.reason,
        label: one.label, colour: colour, demand: false, path: "", lx: 0, ly: 0, anchor: "middle" };
      if (a === b && !picture.centre && a.side === "centre") { link.inColumn = { a: a, b: b }; links.push(link); return; }
      if (a === b) { selfLink(link, a); links.push(link); return; }
      var withCentre = a.centre || b.centre;
      var other = a.centre ? b : a;
      if (withCentre && (other.side === "left" || other.side === "right")) {
        sideLink(link, a, b, other);
        links.push(link);
      } else if (withCentre && other.side === "below") {
        return;
      } else if (!picture.centre && a.column === b.column && a.side === "centre") {
        link.inColumn = { a: a, b: b };
        links.push(link);
      } else if (!picture.centre && a.side === b.side && a.column !== b.column && a.side === "centre") {
        rowLink(link, a, b, top, rowHeight, arcs);
        links.push(link);
      } else if (!picture.centre && a.side !== b.side && a.side !== "below" && b.side !== "below") {
        sideLink(link, a, b, a.x < b.x ? b : a);
        links.push(link);
      } else {
        link.demand = true;
        freeLink(link, a, b);
        demand.push(link);
      }
    });
    /* Two links between the same two boxes (one each way): the second a little lower, its label under its line. */
    var pairs = new Map();
    links.concat(demand).forEach(function (link) {
      var key = [link.from, link.to].sort().join("\u0000");
      var k = pairs.get(key) || 0;
      pairs.set(key, k + 1);
      if (k && link.from !== link.to) { link.path = shiftPath(link.path, 9 * k); link.ly += 9 * k + 14; }
    });
    if (demand.length <= 30) demand.forEach(function (link) { link.demand = false; });
    columnLinks(links.filter(function (link) { return link.inColumn; }), measure);
    links.push.apply(links, demand);
    buses.forEach(function (bus) {
      var col = cols[bus.column];
      var hx = col.x + 10, hy = col.y - 4;
      var sx = centreBox.x + centreBox.width / 2, sy = centreBox.y + centreBox.height;
      var mid = (sy + hy) / 2;
      links.push({ bus: bus.column, from: picture.centre, to: null, kind: Object.keys(bus.kinds).sort().join(", "), count: bus.links.length, states: bus.states, reason: null,
        label: bus.label, colour: bus.colour, demand: false, inHeading: true,
        members: bus.links.map(function (one) { return { from: one.edge.from, to: one.edge.to, kind: one.edge.kind, states: one.states, reason: one.reason, place: one.edge.place }; }),
        path: "M" + r(sx) + " " + r(sy) + " C" + r(sx) + " " + r(mid) + " " + r(hx) + " " + r(mid) + " " + r(hx) + " " + r(hy),
        lx: hx, ly: hy, anchor: "start" });
    });
    width = Math.max(width, Math.ceil(links.reduce(function (most, link) { return link.inHeading ? most : Math.max(most, link.lx + (link.anchor === "start" ? measure(link.label, "link") : link.anchor === "middle" ? measure(link.label, "link") / 2 : 0)); }, 0)) + SIZE.margin);
    var lowest = links.reduce(function (most, link) { return Math.max(most, link.low || 0); }, 0);
    var highest = links.reduce(function (most, link) { return Math.min(most, link.high === undefined ? Infinity : link.high); }, Infinity);
    var shift = highest < 12 ? Math.ceil(12 - highest) : 0;
    /* Arcs and labels left of the first column move everything right, as arcs above move it down. */
    var leftmost = links.reduce(function (most, link) { return link.minX === undefined ? most : Math.min(most, link.minX); }, Infinity);
    var dx = leftmost < SIZE.margin ? Math.ceil(SIZE.margin - leftmost) : 0;
    if (dx) {
      cols.forEach(function (col) { col.x += dx; col.boxes.forEach(function (box) { box.x += dx; }); });
      headings.forEach(function (heading) { heading.x += dx; });
      links.forEach(function (link) { link.path = shiftPath(link.path, dx, true); link.lx += dx; });
      width += dx;
    }
    if (shift) {
      boxes = [];
      cols.forEach(function (col) { col.y += shift; col.boxes.forEach(function (box) { box.y += shift; }); });
      headings.forEach(function (heading) { heading.y += shift; });
      links.forEach(function (link) { link.path = shiftPath(link.path, shift); link.ly += shift; });
    }
    height = Math.max(height + shift, lowest + shift + 18);
    cols.forEach(function (col) { boxes.push.apply(boxes, col.boxes); });
    return { width: Math.ceil(width), height: Math.ceil(height), boxes: boxes, headings: headings, links: links, columns: cols.map(function (col) {
      return { index: col.index, side: col.side, heading: col.heading, group: col.group, x: col.x, y: col.y, width: col.width, height: col.height, hidden: col.fold.hidden.slice(), all: col.all.slice() };
    }) };
  }

  /** The gutter between centre columns with no centre node (the parts of a workspace): wide enough for their labels. */
  function centreGutter(shown, byId, measure) {
    var widest = 0;
    shown.forEach(function (one) {
      var a = byId.get(one.edge.from), b = byId.get(one.edge.to);
      if (a.side === "centre" && b.side === "centre" && Math.abs(a.column - b.column) === 1) widest = Math.max(widest, measure(one.label, "link"));
    });
    return Math.max(110, Math.ceil(widest) + 40);
  }

  var r = function (n) { return Math.round(n * 10) / 10; };
  /** A path moved down by `d` (its y coordinates), or right with `across` (its x coordinates). */
  function shiftPath(path, d, across) {
    var odd = false;
    return path.replace(/-?\d+(?:\.\d+)?/g, function (number) { odd = !odd; return odd === !!across ? String(r(Number(number) + d)) : number; });
  }

  /**
   * A link between boxes in different bands: one curve from the right edge of the box on the left to the left edge of
   * the other, its arrow at the link's `to` end. Its label sits in the gutter beside `near` (the box that is not the
   * centre), above its end of the line, so each label stands beside its own box.
   */
  function sideLink(link, a, b, near) {
    var leftBox = a.x <= b.x ? a : b;
    var rightBox = leftBox === a ? b : a;
    var sx = leftBox.x + leftBox.width, sy = leftBox.y + leftBox.height / 2;
    var ex = rightBox.x, ey = rightBox.y + rightBox.height / 2;
    var dx = (ex - sx) / 2;
    link.path = "M" + r(sx) + " " + r(sy) + " C" + r(sx + dx) + " " + r(sy) + " " + r(ex - dx) + " " + r(ey) + " " + r(ex) + " " + r(ey);
    link.reverse = link.to === leftBox.id;
    if (near === leftBox) { link.lx = sx + 6; link.ly = sy - 5; link.anchor = "start"; } else { link.lx = ex - 6; link.ly = ey - 5; link.anchor = "end"; }
  }

  /** A box's link to itself (a part's uses inside it): a loop out of its right edge, its label beside the loop. */
  function selfLink(link, a) {
    var x = a.x + a.width, y1 = a.y + a.height * 0.3, y2 = a.y + a.height * 0.7;
    link.path = "M" + r(x) + " " + r(y1) + " C" + r(x + 30) + " " + r(y1) + " " + r(x + 30) + " " + r(y2) + " " + r(x) + " " + r(y2);
    link.lx = x + 28; link.ly = (y1 + y2) / 2 + 4; link.anchor = "start";
  }

  /**
   * Links between boxes of one column (an overview's parts, top to bottom): a link down (or to itself) arcs out on
   * the right, a link up on the left, each one curve. The shorter a link, the closer its arc; each label stands on its
   * arc's outermost point, and the arcs are spaced so no two labels touch. Where several links meet one box edge,
   * their ends are spread along it, ordered by where each goes, so no two share a point.
   */
  function columnLinks(links, measure) {
    var sides = { right: [], left: [] };
    links.forEach(function (link) { var a = link.inColumn.a, b = link.inColumn.b; (a === b || a.row < b.row ? sides.right : sides.left).push(link); });
    Object.keys(sides).forEach(function (side) {
      var list = sides[side];
      var ends = new Map();
      var put = function (box, end) { (ends.get(box) || ends.set(box, []).get(box)).push(end); };
      list.forEach(function (link) {
        var a = link.inColumn.a, b = link.inColumn.b;
        put(a, { link: link, which: "y1", toward: a === b ? -2 : b.row });
        put(b, { link: link, which: "y2", toward: a === b ? -1 : a.row });
      });
      ends.forEach(function (list, box) {
        list.sort(function (p, q) { return p.toward - q.toward; });
        list.forEach(function (end, index) { end.link[end.which] = box.y + box.height * (0.18 + 0.64 * (index + 0.5) / list.length); });
      });
      list.sort(function (p, q) { return Math.abs(p.inColumn.a.row - p.inColumn.b.row) - Math.abs(q.inColumn.a.row - q.inColumn.b.row) || p.inColumn.a.row - q.inColumn.a.row; });
      var apex = 0, before = 0;
      list.forEach(function (link) {
        var a = link.inColumn.a;
        var right = side === "right";
        var w = measure(link.label, "link");
        apex = apex ? apex + (before + w) / 2 + 10 : Math.max(22, w / 2 + 8);
        before = w;
        var reach = apex / 0.75;
        var x = right ? a.x + a.width : a.x;
        var out = right ? x + reach : x - reach;
        link.path = "M" + r(x) + " " + r(link.y1) + " C" + r(out) + " " + r(link.y1) + " " + r(out) + " " + r(link.y2) + " " + r(x) + " " + r(link.y2);
        link.lx = right ? x + apex : x - apex; link.ly = (link.y1 + link.y2) / 2 + 4; link.anchor = "middle";
        link.minX = right ? x : x - apex - w / 2;
        link.reverse = false;
      });
    });
    links.forEach(function (link) { delete link.inColumn; delete link.y1; delete link.y2; });
  }

  /** A link between two centre columns of a row: adjacent ones directly, others as an arc above (forward) or below. */
  function rowLink(link, a, b, top, rowHeight, arcs) {
    var forward = a.x < b.x;
    var adjacent = Math.abs(a.column - b.column) === 1;
    if (forward && adjacent) {
      var sx = a.x + a.width, sy = a.y + a.height / 2 - 6, ex = b.x, ey = b.y + b.height / 2 - 6;
      var dx = (ex - sx) / 2;
      link.path = "M" + r(sx) + " " + r(sy) + " C" + r(sx + dx) + " " + r(sy) + " " + r(ex - dx) + " " + r(ey) + " " + r(ex) + " " + r(ey);
      link.lx = (sx + ex) / 2; link.ly = Math.min(sy, ey) - 6; link.anchor = "middle";
      return;
    }
    var above = forward;
    var k = above ? arcs.above++ : arcs.below++;
    var x1 = a.x + a.width * (forward ? 0.7 : 0.3), x2 = b.x + b.width * (forward ? 0.3 : 0.7);
    var y1 = above ? a.y : a.y + a.height, y2 = above ? b.y : b.y + b.height;
    var lift = above ? Math.min(a.y, b.y) - 28 - 18 * k : Math.max(a.y + a.height, b.y + b.height) + 28 + 18 * k;
    var cy = above ? lift - (Math.min(y1, y2) - lift) * 0.33 : lift + (lift - Math.max(y1, y2)) * 0.33;
    link.path = "M" + r(x1) + " " + r(y1) + " C" + r(x1) + " " + r(cy) + " " + r(x2) + " " + r(cy) + " " + r(x2) + " " + r(y2);
    link.lx = (x1 + x2) / 2; link.ly = above ? lift - 2 : lift + 12; link.anchor = "middle";
    if (above) link.high = lift - 14; else link.low = lift + 14;
  }

  /** Any other link: right edge to left edge across columns, or a bulge to the right inside one column. */
  function freeLink(link, a, b) {
    if (a.x === b.x) {
      var x = a.x + a.width, y1 = a.y + a.height / 2, y2 = b.y + b.height / 2;
      link.path = "M" + r(x) + " " + r(y1) + " C" + r(x + 36) + " " + r(y1) + " " + r(x + 36) + " " + r(y2) + " " + r(x) + " " + r(y2);
      link.lx = x + 30; link.ly = (y1 + y2) / 2; link.anchor = "start";
      return;
    }
    var leftBox = a.x < b.x ? a : b, rightBox = leftBox === a ? b : a;
    var sx = leftBox.x + leftBox.width, sy = leftBox.y + leftBox.height / 2, ex = rightBox.x, ey = rightBox.y + rightBox.height / 2;
    var dx = (ex - sx) / 2;
    link.path = "M" + r(sx) + " " + r(sy) + " C" + r(sx + dx) + " " + r(sy) + " " + r(ex - dx) + " " + r(ey) + " " + r(ex) + " " + r(ey);
    link.reverse = link.to === leftBox.id;
    link.lx = (sx + ex) / 2; link.ly = (sy + ey) / 2 - 5; link.anchor = "middle";
  }

  /* ------------------------------------------------------------------------------------------------------------ */
  /* Search and the outline.                                                                                      */

  /** The text a node is found by: its label, words, place, id (its path and symbol name) and its notes' words. */
  function searchText(node) {
    if (node._text === undefined) {
      node._text = [node.label, node.words || "", node.place || "", node.id].concat((node.notes || []).map(function (note) { return note.words; })).join("\n").toLowerCase();
    }
    return node._text;
  }

  /** The ids of the nodes of a level that hold every word of the query; null for an empty query (nothing filtered). */
  function searchMatches(level, query) {
    var words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    var out = new Set();
    level.nodes.forEach(function (node) {
      var text = searchText(node);
      if (words.every(function (word) { return text.indexOf(word) >= 0; })) out.add(node.id);
    });
    return out;
  }

  /**
   * The outline of a level as rows, in the model's order: its groups as a tree by `parent`, each with its nodes; under
   * a node, the nodes that link to it by the view's nesting kind (the intents that serve it), at every depth, once
   * per parent. A node that has a parent is listed under it, not on its own. With `outline.alone`, the nodes with no
   * such link at all are listed last under that heading. `expanded`: the keys open; `found`: the search's ids (only
   * they and the rows above them are listed, open).
   */
  function outlineRows(level, expanded, found) {
    var nodes = nodeMap(level);
    var nest = level.outline && level.outline.nest;
    var parents = new Map();
    var children = new Map();
    if (nest) level.edges.forEach(function (edge) {
      if (edge.kind !== nest || edge.from === edge.to || !nodes.has(edge.from) || !nodes.has(edge.to)) return;
      (children.get(edge.to) || children.set(edge.to, []).get(edge.to)).push(edge.from);
      (parents.get(edge.from) || parents.set(edge.from, []).get(edge.from)).push(edge.to);
    });
    var order = new Map(level.nodes.map(function (node, index) { return [node.id, index]; }));
    children.forEach(function (list) { list.sort(function (a, b) { return order.get(a) - order.get(b); }); });
    var alone = level.outline && level.outline.alone ? new Set(level.nodes.filter(function (node) { return !parents.has(node.id) && !children.has(node.id) && node.kind === "intent"; }).map(function (node) { return node.id; })) : new Set();
    /* Whether a node or anything under it is found. */
    var hit = new Map();
    var holds = function (id, seen) {
      if (!found) return true;
      if (hit.has(id)) return hit.get(id);
      var yes = found.has(id) || (children.get(id) || []).some(function (child) { return !seen.has(child) && holds(child, new Set(seen).add(child)); });
      hit.set(id, yes);
      return yes;
    };
    var rows = [];
    var nodeRows = function (id, depth, path, seen) {
      if (!holds(id, seen)) return;
      var key = "n|" + path + id;
      var kids = (children.get(id) || []).filter(function (child) { return !seen.has(child); });
      var open = found ? true : expanded.has(key) ? expanded.get(key) : depth < 3;
      var also = (parents.get(id) || []).length > 1 ? parents.get(id).filter(function (one) { return path.indexOf(one + ">") < 0; }) : [];
      rows.push({ type: "node", id: id, key: key, depth: depth, children: kids.length, open: open, also: also });
      if (open) kids.forEach(function (child) { nodeRows(child, depth + 1, path + id + ">", new Set(seen).add(child)); });
    };
    /* A group's rows, or none when nothing in it is listed (its nodes all stand under a parent elsewhere, or none is found). */
    /* A node listed under more groups than its own (a story told in two domains) is listed under each. */
    var listedIn = function (node, id) { return node.group === id || (level.outline && level.outline.groupsOf && (level.outline.groupsOf[node.id] || []).indexOf(id) >= 0); };
    var groupRows = function (group, depth) {
      var members = level.nodes.filter(function (node) { return listedIn(node, group.id) && !parents.has(node.id) && !alone.has(node.id); });
      var subs = level.groups.filter(function (one) { return one.parent === group.id; });
      var key = "g|" + group.id;
      var open = found ? true : expanded.has(key) ? expanded.get(key) : depth < 3;
      var saved = rows;
      rows = [];
      members.forEach(function (node) { nodeRows(node.id, depth + 1, "", new Set([node.id])); });
      subs.forEach(function (sub) { rows.push.apply(rows, groupRows(sub, depth + 1)); });
      var inside = rows;
      rows = saved;
      if (!inside.length) return [];
      var count = inside.filter(function (row) { return row.depth === depth + 1; }).length;
      var held = members.map(function (node) { return node.id; });
      inside.forEach(function (row) { if (row.type === "node" && held.indexOf(row.id) < 0) held.push(row.id); });
      return [{ type: "group", id: group.id, key: key, depth: depth, children: count, open: open, held: held }].concat(open ? inside : []);
    };
    /* The centre of the level first when it stands in no group, then the groups, then nodes in no group. */
    var loose = level.nodes.filter(function (node) { return node.group === null && !parents.has(node.id) && !alone.has(node.id); });
    var centre = level.picture && level.picture.centre;
    loose.filter(function (node) { return node.id === centre; }).forEach(function (node) { nodeRows(node.id, 0, "", new Set([node.id])); });
    level.groups.filter(function (group) { return group.parent === null; }).forEach(function (group) { rows.push.apply(rows, groupRows(group, 0)); });
    var rest = loose.filter(function (node) { return node.id !== centre && holds(node.id, new Set([node.id])); });
    if (rest.length) {
      var restKey = "s|loose";
      var restOpen = found ? true : expanded.has(restKey) ? expanded.get(restKey) : true;
      rows.push({ type: "section", id: "loose", key: restKey, depth: 0, label: "outside these groups", children: rest.length, open: restOpen, held: rest.map(function (node) { return node.id; }) });
      if (restOpen) rest.forEach(function (node) { nodeRows(node.id, 1, "", new Set([node.id])); });
    }
    var lone = level.nodes.filter(function (node) { return alone.has(node.id) && holds(node.id, new Set([node.id])); });
    if (lone.length) {
      var loneKey = "s|alone";
      var loneOpen = found ? true : expanded.has(loneKey) ? expanded.get(loneKey) : true;
      rows.push({ type: "section", id: "alone", key: loneKey, depth: 0, label: level.outline.alone, children: lone.length, open: loneOpen, held: lone.map(function (node) { return node.id; }) });
      if (loneOpen) lone.forEach(function (node) { nodeRows(node.id, 1, "", new Set([node.id])); });
    }
    return rows;
  }

  /** Whether a level can be outlined by domain: some intent of it is filed, and the glossary's entries are its groups. */
  function filedLevel(level) {
    return level.groups.some(function (group) { return group.kind === "domain" || group.kind === "category"; });
  }

  /**
   * The outline of a level by domain: each domain of the level's groups, in their order, with each of its categories
   * that files an intent of the level, and under it those intents (by their own categories or those reached through
   * what they serve), in the model's order; then each category in no domain the same way; then `NOT FILED`, the intents
   * with no category, own or through. An intent in two domains or categories is listed under each. Rows as
   * `outlineRows` makes them; `expanded` and `found` as there.
   */
  function outlineByDomain(level, expanded, found) {
    var intents = level.nodes.filter(function (node) { return node.kind === "intent"; });
    var categoriesOf = function (node) {
      var filing = node.filing;
      return filing ? filing.categories.concat(filing.through.map(function (one) { return one.category; })) : [];
    };
    var listed = function (node) { return !found || found.has(node.id); };
    var rows = [];
    var nodeRow = function (node, depth, path) { rows.push({ type: "node", id: node.id, key: "n|" + path + node.id, depth: depth, children: 0, open: false, also: [] }); };
    var categoryRows = function (name, depth, path) {
      var members = intents.filter(function (node) { return categoriesOf(node).indexOf(name) >= 0 && listed(node); });
      if (!members.length) return [];
      var key = "c|" + path + name;
      var open = found ? true : expanded.has(key) ? expanded.get(key) : true;
      var saved = rows;
      rows = [];
      if (open) members.forEach(function (node) { nodeRow(node, depth + 1, path + name + ">"); });
      var inside = rows;
      rows = saved;
      return [{ type: "group", id: "category:" + name, key: key, depth: depth, children: members.length, open: open, held: members.map(function (node) { return node.id; }) }].concat(inside);
    };
    var inDomain = new Set();
    level.groups.filter(function (group) { return group.kind === "domain"; }).forEach(function (domain) {
      var inside = [];
      (domain.categories || []).forEach(function (name) { inDomain.add(name); inside = inside.concat(categoryRows(name, 1, domain.id + ">")); });
      if (!inside.length) return;
      var key = "d|" + domain.id;
      var open = found ? true : expanded.has(key) ? expanded.get(key) : true;
      var held = [];
      inside.forEach(function (row) { if (row.type === "group") row.held.forEach(function (id) { if (held.indexOf(id) < 0) held.push(id); }); });
      var count = inside.filter(function (row) { return row.depth === 1; }).length;
      rows.push({ type: "group", id: domain.id, key: key, depth: 0, children: count, open: open, held: held });
      if (open) rows.push.apply(rows, inside);
    });
    level.groups.filter(function (group) { return group.kind === "category" && !inDomain.has(group.id.slice("category:".length)); }).forEach(function (group) {
      rows.push.apply(rows, categoryRows(group.id.slice("category:".length), 0, ""));
    });
    var none = intents.filter(function (node) { return !categoriesOf(node).length && listed(node); });
    if (none.length) {
      var noneKey = "s|unfiled";
      var noneOpen = found ? true : expanded.has(noneKey) ? expanded.get(noneKey) : true;
      rows.push({ type: "section", id: "unfiled", key: noneKey, depth: 0, label: "NOT FILED: no category of its own or through what it serves", children: none.length, open: noneOpen,
        held: none.map(function (node) { return node.id; }) });
      if (noneOpen) none.forEach(function (node) { nodeRow(node, 1, "unfiled>"); });
    }
    return rows;
  }

  /* ------------------------------------------------------------------------------------------------------------ */
  /* The editor's panel: what the page tells it and takes back from it.                                          */

  /** An intent node's slug (its id is `intent:<slug>`); null for any other node. */
  function intentSlug(node) {
    return node && node.kind === "intent" && /^intent:/.test(node.id) ? node.id.slice("intent:".length) : null;
  }

  /**
   * Where the page was, taken back after the panel loads it again (a save, or the panel shown again): the levels it
   * came through, as their commands, kept while this page still holds each one in turn; the focus, kept when its last
   * level still holds that node, else that level's own centre. `levels`: the page's levels by command.
   */
  function restoredTrail(first, levels, commands, focus) {
    var trail = [{ level: first, focus: first.picture.centre }];
    (commands || []).slice(1).every(function (command) {
      var level = levels.get(command);
      if (!level || level === trail[trail.length - 1].level) return false;
      trail.push({ level: level, focus: level.picture.centre });
      return true;
    });
    var last = trail[trail.length - 1];
    var kept = !focus || nodeMap(last.level).has(focus);
    if (focus && kept) last.focus = focus;
    return { trail: trail, focusKept: kept };
  }

  var api = {
    unpack: unpack, stateForm: stateForm, colourOf: colourOf, strongest: strongest, whatIfMarks: whatIfMarks, statesNow: statesNow, shownStates: shownStates,
    shownLink: shownLink, charMeasure: charMeasure, shortenMiddle: shortenMiddle, wrapText: wrapText, boxLines: boxLines, foldColumn: foldColumn,
    aroundPicture: aroundPicture, pictureFor: pictureFor, layoutPicture: layoutPicture, searchMatches: searchMatches, outlineRows: outlineRows,
    outlineByDomain: outlineByDomain, filedLevel: filedLevel,
    linkLabel: linkLabel, intentSlug: intentSlug, restoredTrail: restoredTrail, MAX_BOXES: MAX_BOXES,
  };
  global.PalView = api;
  if (typeof document === "undefined" || !document.getElementById("pal-view-data")) return;

  /* ------------------------------------------------------------------------------------------------------------ */
  /* The page.                                                                                                    */

  var data = JSON.parse(document.getElementById("pal-view-data").textContent);
  var levels = unpack(data);
  var byCommand = new Map(levels.map(function (level) { return [level.command, level]; }));
  var colours = data.colours || {};
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (text) { return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); };
  var state = {
    trail: [{ level: levels[0], focus: levels[0].picture.centre }],
    expanded: new Map(),
    query: "",
    found: null,
    /* How the outline is laid out where the level is filed: "file" (by PAL file, the model's groups) or "domain". */
    outlineBy: "file",
    active: null,
    selectedLink: null,
    cursor: null,
    layout: null,
    picture: null,
  };
  var here = function () { return state.trail[state.trail.length - 1]; };

  /*
   * The host. In the PAL extension's panel (a VS Code webview, where acquireVsCodeApi exists) a click on a place or on
   * Show in Decisions is a message the editor answers by opening the file at its line or revealing the intent, the
   * editor's theme is the page's, and the page says where it is so the panel can bring it back after a refresh. In a
   * browser none of this runs: a place is text and a vscode:// link, and the theme button is the page's own.
   */
  var editor = typeof global.acquireVsCodeApi === "function" ? global.acquireVsCodeApi() : null;

  /* A canvas measures text in the page's own font; without one, the character rule (wider than any font). */
  var measure = (function () {
    var canvas = document.createElement("canvas");
    var ctx = canvas.getContext && canvas.getContext("2d");
    if (!ctx) return charMeasure;
    var family = getComputedStyle(document.body).fontFamily || "sans-serif";
    var fonts = { name: "600 13px " + family, link: "10.5px " + family, heading: "600 11.5px " + family, "st-red": "600 11.5px " + family, "st-yellow": "600 11.5px " + family, "st-dim": "italic 11.5px " + family };
    var cache = new Map();
    return function (text, cls) {
      var key = cls + "\u0000" + text;
      var hit = cache.get(key);
      if (hit !== undefined) return hit;
      ctx.font = fonts[cls] || "11.5px " + family;
      var width = ctx.measureText(String(text)).width * 1.04 + 1;
      cache.set(key, width);
      return width;
    };
  })();

  /* ---- theme ---- */
  var theme = null;
  try { theme = localStorage.getItem("pal-view-theme"); } catch (e) { theme = null; }
  var systemDark = function () { return global.matchMedia && global.matchMedia("(prefers-color-scheme: dark)").matches; };
  function applyTheme() {
    if (theme === "light" || theme === "dark") document.documentElement.setAttribute("data-theme", theme); else document.documentElement.removeAttribute("data-theme");
    var dark = theme ? theme === "dark" : systemDark();
    $("theme-button").textContent = dark ? "Light theme" : "Dark theme";
    $("theme-button").setAttribute("aria-label", dark ? "Switch to the light theme (now dark)" : "Switch to the dark theme (now light)");
  }
  $("theme-button").addEventListener("click", function () {
    var dark = theme ? theme === "dark" : systemDark();
    theme = dark ? "light" : "dark";
    try { localStorage.setItem("pal-view-theme", theme); } catch (e) { /* the choice lasts this visit */ }
    applyTheme();
  });
  /* In the editor its theme decides (light, dark or high contrast, view.css): the page's own toggle is not shown. */
  if (editor) $("theme-button").hidden = true;
  else applyTheme();

  /* ---- legend ---- */
  function renderLegend() {
    var level = levels[0];
    var rows = level.legend.map(function (row) {
      return "<li><span class=\"swatch " + esc(row.colour) + "\" aria-hidden=\"true\"></span><span><strong>" + esc(row.state) + "</strong> (" + esc(row.colour) + "): " + esc(row.meaning) + "</span></li>";
    }).join("");
    $("legend").innerHTML = "<strong>Legend</strong><ul>" + rows + "</ul><p>Every state is written in words in its box, its outline row and its details; colour only repeats it. " +
      "A yellow link's reason shows when the link or one of its ends is selected or under the pointer. A dashed box: no PAL file covers it.</p>";
  }
  $("legend-button").addEventListener("click", function () {
    var open = $("legend").hidden;
    $("legend").hidden = !open;
    $("legend-button").setAttribute("aria-expanded", String(open));
  });
  renderLegend();

  /* ---- trail ---- */
  function renderTrail() {
    var parts = state.trail.map(function (step, index) {
      var last = index === state.trail.length - 1;
      return last ? "<span class=\"here\" aria-current=\"page\">" + esc(step.level.title) + "</span>" : "<button type=\"button\" data-trail=\"" + index + "\">" + esc(step.level.title) + "</button><span aria-hidden=\"true\">\u203a</span>";
    });
    $("trail").innerHTML = state.trail.length > 1 ? parts.join(" ") : "<span class=\"here\">" + esc(here().level.question) + "</span>";
  }
  $("trail").addEventListener("click", function (event) {
    var button = event.target.closest("[data-trail]");
    if (!button) return;
    state.trail = state.trail.slice(0, Number(button.getAttribute("data-trail")) + 1);
    render();
  });

  /* ---- outline ---- */
  function nodeColour(node, level) { return strongest(colours, shownStates(node, level, state.active)); }
  function statesHtml(states) {
    return states.map(function (one) { var c = colourOf(colours, one); return c ? "<span class=\"state-" + c + "\">" + esc(one) + "</span>" : esc(one); }).join(" \u00b7 ");
  }
  function renderOutline() {
    var level = here().level;
    var nodes = nodeMap(level);
    var groups = groupMap(level);
    var byDomain = state.outlineBy === "domain" && filedLevel(level);
    var rows = byDomain ? outlineByDomain(level, state.expanded, state.found) : outlineRows(level, state.expanded, state.found);
    state.rows = rows;
    renderOutlineBy(level);
    var focus = here().focus;
    if (!state.cursor || !rows.some(function (row) { return row.key === state.cursor; })) {
      var at = rows.filter(function (row) { return row.type === "node" && row.id === focus; })[0] || rows[0];
      state.cursor = at ? at.key : null;
    }
    var html = rows.map(function (row) {
      var twisty = row.children ? (row.open ? "\u25be" : "\u25b8") : "";
      var common = " role=\"treeitem\" aria-level=\"" + (row.depth + 1) + "\" data-key=\"" + esc(row.key) + "\" tabindex=\"" + (row.key === state.cursor ? "0" : "-1") + "\"" +
        (row.children ? " aria-expanded=\"" + row.open + "\"" : "") + " data-depth=\"" + row.depth + "\"";
      if (row.type === "group" || row.type === "section") {
        var group = groups.get(row.id);
        var label = row.type === "section" ? row.label : group.label;
        var drill = group && group.open && byCommand.has(group.open) ? " \u00b7 opens in this page" : "";
        /* What it holds that is red or yellow, said on the row (so a closed group still shows it). */
        var loud = { red: 0, yellow: 0 };
        (row.held || []).forEach(function (id) { var c = nodeColour(nodes.get(id), level); if (c === "red" || c === "yellow") loud[c] += 1; });
        if (loud.red) drill += " \u00b7 <span class=\"state-red\">" + loud.red + " red</span>";
        if (loud.yellow) drill += " \u00b7 <span class=\"state-yellow\">" + loud.yellow + " yellow</span>";
        return "<div class=\"row group\"" + common + " aria-selected=\"false\"><span class=\"twisty\" aria-hidden=\"true\">" + twisty + "</span><span class=\"body\"><span class=\"name\">" +
          esc(label) + "</span><span class=\"meta\">" + row.children + (row.children === 1 ? " item" : " items") + drill + "</span></span></div>";
        /* drill holds markup made above from numbers and fixed words only. */
      }
      var node = nodes.get(row.id);
      var states = shownStates(node, level, state.active);
      var colour = strongest(colours, states);
      var notes = (node.notes || []).length;
      var meta = [statesHtml(states), notes ? "<span class=\"badge\">" + notes + (notes === 1 ? " note" : " notes") + "</span>" : "",
        row.also.length ? "(also under " + esc(row.also.map(function (id) { return nodes.get(id).label; }).join(", ")) + ")" : ""].filter(Boolean).join(" ");
      var found = state.found && state.found.has(node.id) ? " found" : "";
      return "<div class=\"row" + (colour === "red" || colour === "yellow" ? " " + colour : "") + found + "\"" + common + " aria-selected=\"" + (node.id === focus) + "\" data-node=\"" + esc(node.id) + "\">" +
        "<span class=\"twisty\" aria-hidden=\"true\">" + twisty + "</span><span class=\"body\"><span class=\"name\" title=\"" + esc(node.label) + "\">" + esc(shortLabel(node, groups)) + "</span>" +
        (meta ? "<span class=\"meta\">" + meta + "</span>" : "") + "</span></div>";
    }).join("");
    $("outline-tree").innerHTML = (html || "<p class=\"empty\">" + (state.found ? "Nothing in this level holds every word searched for." : "Nothing in this level.") + "</p>");
    /* A row's indent is set on its element, not written as a style attribute: the editor's panel allows no inline style. */
    Array.prototype.forEach.call($("outline-tree").querySelectorAll("[data-depth]"), function (el) { el.style.paddingLeft = (6 + Number(el.getAttribute("data-depth")) * 14) + "px"; });
    var current = $("outline-tree").querySelector("[aria-selected=\"true\"]");
    if (current && current.scrollIntoView) current.scrollIntoView({ block: "nearest" });
    renderElsewhere();
  }
  /** The switch between the outline by PAL file and by domain, shown only where the level is filed. */
  function renderOutlineBy(level) {
    var box = $("outline-by");
    if (!box) return;
    box.hidden = !filedLevel(level);
    Array.prototype.forEach.call(box.querySelectorAll("[data-by]"), function (button) { button.setAttribute("aria-pressed", String(button.getAttribute("data-by") === state.outlineBy)); });
  }
  if ($("outline-by")) $("outline-by").addEventListener("click", function (event) {
    var button = event.target.closest("[data-by]");
    if (!button || button.getAttribute("data-by") === state.outlineBy) return;
    state.outlineBy = button.getAttribute("data-by");
    state.cursor = null;
    renderOutline();
  });
  /** A row's label: a path less the folder its group names already (the whole path is in its details). */
  function shortLabel(node, groups) {
    var group = node.group && groups.get(node.group);
    var prefix = group && /\/$/.test(group.label) ? group.label : "";
    return prefix && node.label.indexOf(prefix) === 0 && node.label.length > prefix.length ? node.label.slice(prefix.length) : node.label;
  }
  function rowOf(key) { return (state.rows || []).filter(function (row) { return row.key === key; })[0]; }
  function toggle(row) { if (!row || !row.children) return; state.expanded.set(row.key, !row.open); renderOutline(); focusCursor(); }
  function focusCursor() { var el = $("outline-tree").querySelector("[data-key=\"" + cssEscape(state.cursor || "") + "\"]"); if (el) el.focus(); }
  function cssEscape(text) { return String(text).replace(/["\\]/g, "\\$&"); }
  $("outline-tree").addEventListener("click", function (event) {
    var el = event.target.closest("[data-key]");
    if (!el) return;
    var row = rowOf(el.getAttribute("data-key"));
    state.cursor = row.key;
    if (event.target.closest(".twisty") || row.type !== "node") { toggle(row); return; }
    focusNode(row.id);
  });
  $("outline-tree").addEventListener("dblclick", function (event) {
    var el = event.target.closest("[data-key]");
    if (!el) return;
    var row = rowOf(el.getAttribute("data-key"));
    if (row.type === "node") drillNode(row.id); else if (row.type === "group") drillGroup(row.id);
  });
  $("outline-tree").addEventListener("keydown", function (event) {
    var rows = state.rows || [];
    var at = rows.findIndex(function (row) { return row.key === state.cursor; });
    var row = rows[at];
    var move = function (index) { if (index < 0 || index >= rows.length) return; state.cursor = rows[index].key; renderOutline(); focusCursor(); };
    switch (event.key) {
      case "ArrowDown": move(at + 1); break;
      case "ArrowUp": move(at - 1); break;
      case "Home": move(0); break;
      case "End": move(rows.length - 1); break;
      case "ArrowRight":
        if (row && row.children && !row.open) toggle(row); else move(at + 1);
        break;
      case "ArrowLeft":
        if (row && row.children && row.open) { toggle(row); break; }
        for (var i = at - 1; i >= 0; i--) if (rows[i].depth < row.depth) { move(i); break; }
        break;
      case "Enter":
        if (!row) break;
        if (row.type === "node") { if (here().focus === row.id) drillNode(row.id); else focusNode(row.id); } else if (row.type === "group" && !drillGroup(row.id)) toggle(row); else if (row.type === "section") toggle(row);
        break;
      case " ":
        if (row) toggle(row);
        break;
      default: return;
    }
    event.preventDefault();
  });

  /* ---- search ---- */
  var searchTimer = null;
  $("search").addEventListener("input", function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      state.query = $("search").value;
      state.fold = null;
      state.found = searchMatches(here().level, state.query);
      state.cursor = null;
      renderOutline();
      announce(state.found ? state.found.size + (state.found.size === 1 ? " row holds" : " rows hold") + " the words searched for in this level" : "Search cleared");
    }, 80);
  });
  $("search").addEventListener("keydown", function (event) {
    if (event.key === "Escape") { $("search").value = ""; state.query = ""; state.found = null; renderOutline(); }
    if (event.key === "ArrowDown") { event.preventDefault(); focusCursor(); }
  });
  /* What the other levels of this page hold that the search finds, each opening its level. */
  function renderElsewhere() {
    if (state.fold) {
      $("elsewhere").innerHTML = "The outline lists the " + state.fold.ids.length + " rows folded in \u201c" + esc(state.fold.heading) + "\u201d. <button type=\"button\" data-unfold>List every row</button>";
      return;
    }
    var words = String(state.query || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) { $("elsewhere").innerHTML = ""; return; }
    var level = here().level;
    var seen = new Set(level.nodes.map(function (node) { return node.id; }));
    var hits = [];
    for (var i = 0; i < levels.length && hits.length < 40; i++) {
      var other = levels[i];
      if (other === level) continue;
      for (var j = 0; j < other.nodes.length && hits.length < 40; j++) {
        var node = other.nodes[j];
        if (seen.has(node.id)) continue;
        var text = searchText(node);
        if (words.every(function (word) { return text.indexOf(word) >= 0; })) { seen.add(node.id); hits.push({ level: i, node: node }); }
      }
    }
    $("elsewhere").innerHTML = hits.length ? "<strong>In other levels of this page</strong> (" + (hits.length === 40 ? "the first 40" : hits.length) + ")<ul>" + hits.map(function (hit) {
      return "<li><button type=\"button\" data-level=\"" + hit.level + "\" data-node=\"" + esc(hit.node.id) + "\">" + esc(hit.node.label) + "</button> <span class=\"kind\">in " + esc(levels[hit.level].title) + "</span></li>";
    }).join("") + "</ul>" : "";
  }
  $("elsewhere").addEventListener("click", function (event) {
    if (event.target.closest("[data-unfold]")) { state.fold = null; state.found = state.query ? searchMatches(here().level, state.query) : null; renderOutline(); return; }
    var button = event.target.closest("[data-level]");
    if (!button) return;
    var level = levels[Number(button.getAttribute("data-level"))];
    state.trail.push({ level: level, focus: button.getAttribute("data-node") });
    state.found = searchMatches(level, state.query);
    render();
  });

  /* ---- focus and drilling ---- */
  function focusNode(id) {
    var step = here();
    state.selectedLink = null;
    state.cursor = null;
    if (nodeMap(step.level).has(id)) { step.focus = id; render(); return; }
    /* A box of the picture's own level that this level does not hold: that level opens, focused on it. */
    var from = state.picture && state.picture.level;
    if (from && from !== step.level && nodeMap(from).has(id)) { state.trail.push({ level: from, focus: id }); state.found = state.query ? searchMatches(from, state.query) : null; render(); }
  }
  function open(level, focus) {
    if (!level || level === here().level) return false;
    state.trail.push({ level: level, focus: focus === undefined ? level.picture.centre : focus });
    state.fold = null;
    state.found = state.query ? searchMatches(level, state.query) : null;
    state.cursor = null;
    render();
    announce("Opened " + level.title);
    return true;
  }
  function drillNode(id) {
    var step = here();
    var node = nodeMap(step.level).get(id) || (state.picture && nodeMap(state.picture.level).get(id));
    if (!node) return false;
    var level = byCommand.get(node.open);
    if (level && level !== step.level) return open(level);
    if (state.picture && state.picture.level !== step.level && nodeMap(state.picture.level).has(id)) return open(state.picture.level, id);
    focusNode(id);
    return false;
  }
  function drillGroup(id) {
    var group = groupMap(here().level).get(id);
    return !!(group && group.open && open(byCommand.get(group.open)));
  }
  function back() {
    if (state.trail.length < 2) { announce("This is the first level of the page"); return; }
    state.trail.pop();
    state.fold = null;
    state.found = state.query ? searchMatches(here().level, state.query) : null;
    state.cursor = null;
    render();
    announce("Back to " + here().level.title);
  }
  document.addEventListener("keydown", function (event) {
    var typing = event.target && (event.target.tagName === "INPUT" || event.target.tagName === "TEXTAREA");
    if (event.key === "Backspace" && !typing) { event.preventDefault(); back(); }
    if (event.key === "/" && !typing) { event.preventDefault(); $("search").focus(); }
  });

  /* ---- diagram ---- */
  function renderDiagram() {
    var step = here();
    var plan = pictureFor(step.level, step.focus, byCommand);
    state.picture = plan;
    var level = plan.level;
    var layout = layoutPicture(plan.picture, level, {
      measure: measure, colours: colours,
      states: function (node, lvl) { return shownStates(node, lvl, state.active); },
      link: function (edge, lvl) { return shownLink(edge, lvl, state.active); },
    });
    state.layout = layout;
    if (!layout.boxes.length) { $("diagram").innerHTML = "<p class=\"empty\">Nothing to draw at this level.</p>"; return; }
    var nodes = nodeMap(level);
    var groups = groupMap(level);
    var focus = step.focus;
    var parts = [];
    parts.push("<svg width=\"" + layout.width + "\" height=\"" + layout.height + "\" viewBox=\"0 0 " + layout.width + " " + layout.height + "\" role=\"img\" aria-label=\"" +
      esc("Diagram of " + (focus && nodes.get(focus) ? nodes.get(focus).label : level.title)) + "\">");
    parts.push("<defs>" + ["", "red", "yellow"].map(function (c) {
      return "<marker id=\"arrow" + (c ? "-" + c : "") + "\" viewBox=\"0 0 10 10\" refX=\"9\" refY=\"5\" markerWidth=\"7\" markerHeight=\"7\" orient=\"auto-start-reverse\"><path class=\"arrow" + (c ? " " + c : "") + "\" d=\"M0 0 L10 5 L0 10 z\"/></marker>";
    }).join("") + "</defs>");
    layout.links.forEach(function (link, index) {
      var cls = "link" + (link.colour === "red" || link.colour === "yellow" ? " " + link.colour : "");
      var marker = "url(#arrow" + (link.colour === "red" || link.colour === "yellow" ? "-" + link.colour : "") + ")";
      var ends = link.bus !== undefined ? "" : link.reverse ? " marker-start=\"" + marker + "\"" : " marker-end=\"" + marker + "\"";
      var title = linkTitle(link, nodes);
      /* A link drawn on demand starts hidden: lightLinks, right after, hides it on its element (no inline style attribute). */
      parts.push("<g class=\"" + cls + "\" data-link=\"" + index + "\"><title>" + esc(title) + "</title>" +
        "<path d=\"" + link.path + "\"" + ends + "/><path class=\"hit\" d=\"" + link.path + "\"/>" +
        (link.inHeading ? "" : "<text x=\"" + r(link.lx) + "\" y=\"" + r(link.ly) + "\" text-anchor=\"" + link.anchor + "\">" + esc(link.label) + "</text>") + "</g>");
    });
    layout.headings.forEach(function (heading) {
      var group = heading.group && groups.get(heading.group);
      var drill = group && group.open && byCommand.has(group.open);
      var y = heading.y;
      var text = heading.lines.map(function (line) {
        y += line.cls === "heading" ? 15 : 14;
        return "<text class=\"" + line.cls + (drill && line.cls === "heading" ? " drill" : "") + "\" x=\"" + r(heading.x) + "\" y=\"" + r(y - 3) + "\">" + esc(line.text) + "</text>";
      }).join("");
      parts.push("<g class=\"head\"" + (drill ? " data-group=\"" + esc(heading.group) + "\" tabindex=\"0\" role=\"button\" aria-label=\"" + esc(heading.text + ": open its level") + "\"" : "") + "><title>" +
        esc(heading.text + (drill ? " (double-click or Enter: open its level in this page)" : "")) + "</title>" + text + "</g>");
    });
    layout.boxes.forEach(function (box) {
      var node = box.id ? nodes.get(box.id) : null;
      var cls = "box" + (box.colour ? " " + box.colour : "") + (box.centre ? " centre" : "") + (box.id && box.id === focus ? " selected" : "") + (box.fold ? " fold" : "");
      var label = node ? node.label + (box.states.length ? ": " + box.states.join(", ") : "") + (byCommand.has(node.open) && byCommand.get(node.open) !== level ? " (Enter: open its level)" : "")
        : box.lines[0][0].text + ", listed in the outline";
      var y = box.y + SIZE.pad;
      var text = box.lines.map(function (line) {
        y += line[0].cls === "name" ? HEIGHT.name : HEIGHT.other;
        return "<text x=\"" + r(box.x + SIZE.pad) + "\" y=\"" + r(y - 4) + "\">" + line.map(function (seg) { return "<tspan class=\"" + seg.cls + "\">" + esc(seg.text) + "</tspan>"; }).join("") + "</text>";
      }).join("");
      parts.push("<g class=\"" + cls + "\" tabindex=\"0\" role=\"button\" aria-label=\"" + esc(label) + "\"" + (box.id ? " data-node=\"" + esc(box.id) + "\"" : " data-fold=\"" + box.column + "\"") + ">" +
        "<title>" + esc(node ? node.label : label) + "</title>" +
        "<rect class=\"frame\" x=\"" + r(box.x) + "\" y=\"" + r(box.y) + "\" width=\"" + box.width + "\" height=\"" + box.height + "\" rx=\"6\"/>" +
        "<rect class=\"ring\" x=\"" + r(box.x - 3) + "\" y=\"" + r(box.y - 3) + "\" width=\"" + (box.width + 6) + "\" height=\"" + (box.height + 6) + "\" rx=\"8\"/>" + text + "</g>");
    });
    parts.push("</svg>");
    $("diagram").innerHTML = parts.join("");
    var scale = fitDiagram();
    var centreBox = layout.boxes.filter(function (box) { return box.centre; })[0];
    var canvas = $("diagram");
    if (centreBox) {
      canvas.scrollTop = Math.max(0, centreBox.y * scale - canvas.clientHeight / 3);
      canvas.scrollLeft = (centreBox.x + centreBox.width) * scale > canvas.clientWidth ? Math.max(0, (centreBox.x + centreBox.width / 2) * scale - canvas.clientWidth / 2) : 0;
    }
    else { canvas.scrollTop = 0; canvas.scrollLeft = 0; }
    lightLinks(focus);
    var banner = $("whatif-banner");
    if (state.active) {
      var counts = { "for the human": 0, "for you": 0, "to look at": 0 };
      state.active.rows.forEach(function (row) { counts[row.owner] += 1; });
      banner.hidden = false;
      banner.innerHTML = "<span>Showing what a change to the words of <strong>" + esc(state.active.label) + "</strong> would reopen: " + counts["for the human"] + " for the human, " +
        counts["for you"] + " for you, " + counts["to look at"] + " to look at. Nothing is changed by this.</span><button type=\"button\" data-whatif-off>Stop showing it</button>";
    } else banner.hidden = true;
  }
  /*
   * A picture wider than its pane is drawn smaller to fit it, down to FIT of its size (the longest arcs of an overview
   * stay in sight); wider still it keeps that size and scrolls inside its own pane, which clips it, so nothing runs
   * under the details. Said again when the window changes size.
   */
  var FIT = 0.7;
  function fitDiagram() {
    var canvas = $("diagram");
    var svg = canvas.querySelector("svg");
    var layout = state.layout;
    if (!svg || !layout) return 1;
    var room = canvas.clientWidth - 2;
    var scale = room > 0 && layout.width > room ? Math.max(FIT, room / layout.width) : 1;
    svg.setAttribute("width", String(Math.floor(layout.width * scale)));
    svg.setAttribute("height", String(Math.ceil(layout.height * scale)));
    return scale;
  }
  global.addEventListener("resize", function () { fitDiagram(); });
  function linkTitle(link, nodes) {
    var name = function (id) { var node = id && nodes.get(id); return node ? node.label : id || ""; };
    if (link.bus !== undefined) return "From " + name(link.from) + " to the column below: " + link.label;
    return name(link.from) + " " + link.kind + " " + name(link.to) + (link.count > 1 ? " (" + link.count + ")" : "") + (link.states.length ? ": " + link.states.join(", ") : "") +
      (link.reason ? ". " + link.reason : "") + (link.place ? " (at " + link.place + ")" : "");
  }
  /* The links touching a box are drawn and lit while it is selected or under the pointer; the reason is said below. */
  function lightLinks(id, hover) {
    var layout = state.layout;
    if (!layout) return;
    var svg = $("diagram").querySelector("svg");
    if (!svg) return;
    layout.links.forEach(function (link, index) {
      var el = svg.querySelector("[data-link=\"" + index + "\"]");
      if (!el) return;
      var touches = id && (link.from === id || link.to === id || (link.members || []).some(function (one) { return one.from === id || one.to === id; }));
      var selected = state.selectedLink === index;
      el.classList.toggle("lit", !!(touches || selected));
      if (link.demand) el.style.display = touches || selected ? "" : "none";
    });
    var nodes = nodeMap(state.picture.level);
    var info = "";
    var said = layout.links.filter(function (link, index) { return state.selectedLink === index || (hover && id && (link.from === id || link.to === id)); });
    var coloured = said.filter(function (link) { return link.reason; });
    if (coloured.length) info = coloured.slice(0, 3).map(function (link) { return linkTitle(link, nodes); }).join(" | ") + (coloured.length > 3 ? " | " + (coloured.length - 3) + " more in the details" : "");
    else if (said.length) info = linkTitle(said[0], nodes);
    $("link-info").textContent = info;
  }
  $("diagram").addEventListener("click", function (event) {
    var heading = event.target.closest("[data-group]");
    if (heading) return;
    var link = event.target.closest("[data-link]");
    if (link) { state.selectedLink = Number(link.getAttribute("data-link")); lightLinks(here().focus); renderDetails(); return; }
    var box = event.target.closest(".box");
    if (!box) return;
    if (box.hasAttribute("data-fold")) { showFold(Number(box.getAttribute("data-fold"))); return; }
    focusNode(box.getAttribute("data-node"));
  });
  $("diagram").addEventListener("dblclick", function (event) {
    var heading = event.target.closest("[data-group]");
    if (heading) { drillGroupIn(state.picture.level, heading.getAttribute("data-group")); return; }
    var box = event.target.closest(".box[data-node]");
    if (box) drillNode(box.getAttribute("data-node"));
  });
  $("diagram").addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    var heading = event.target.closest("[data-group]");
    if (heading) { event.preventDefault(); drillGroupIn(state.picture.level, heading.getAttribute("data-group")); return; }
    var box = event.target.closest(".box");
    if (!box) return;
    event.preventDefault();
    if (box.hasAttribute("data-fold")) { showFold(Number(box.getAttribute("data-fold"))); return; }
    var id = box.getAttribute("data-node");
    if (event.key === "Enter" && !drillNode(id)) focusNode(id);
    else if (event.key === " ") focusNode(id);
  });
  $("diagram").addEventListener("mouseover", function (event) {
    var box = event.target.closest(".box[data-node]");
    var link = event.target.closest("[data-link]");
    if (box) lightLinks(box.getAttribute("data-node"), true);
    else if (link) {
      var one = state.layout.links[Number(link.getAttribute("data-link"))];
      $("link-info").textContent = linkTitle(one, nodeMap(state.picture.level));
    }
  });
  $("diagram").addEventListener("mouseleave", function () { lightLinks(here().focus); });
  function drillGroupIn(level, id) {
    var group = groupMap(level).get(id);
    if (group && group.open) open(byCommand.get(group.open));
  }
  /* A folded column: the outline lists its rows alone (as a search would), and the details list them. */
  function showFold(index) {
    var column = state.layout.columns.filter(function (one) { return one.index === index; })[0];
    if (!column) return;
    var hidden = column.hidden;
    if (!hidden.some(function (id) { return nodeMap(here().level).has(id); }) && state.picture.level !== here().level) open(state.picture.level, state.picture.picture.centre);
    var level = here().level;
    state.fold = { heading: column.heading, ids: hidden.filter(function (id) { return nodeMap(level).has(id); }) };
    state.found = new Set(state.fold.ids);
    state.cursor = null;
    renderOutline();
    var nodes = nodeMap(level);
    $("details").innerHTML = "<h3>" + hidden.length + " more in \u201c" + esc(column.heading) + "\u201d</h3><p>A column of the diagram draws 39 boxes and folds the rest into one. The outline now lists these alone. Each of them:</p><ul>" +
      state.fold.ids.map(function (id) { var node = nodes.get(id); return "<li><button type=\"button\" class=\"linkish\" data-focus=\"" + esc(id) + "\">" + esc(node.label) + "</button> " + statesHtml(shownStates(node, level, state.active)) + "</li>"; }).join("") + "</ul>";
  }

  /* ---- details ---- */
  function placeHtml(place) {
    if (!place) return "";
    var text = "<span class=\"place\">" + esc(place).replace(/\//g, "/<wbr>") + "</span>";
    /* In the editor's panel the editor opens it (a message); in a browser, a vscode:// link when the page knows the root. */
    if (editor) return text + " <button type=\"button\" class=\"linkish\" data-place=\"" + esc(place) + "\">open in the editor</button>";
    if (!data.root) return text;
    var match = /^(.*?):(\d+)(?:-\d+)?$/.exec(place);
    var path = match ? match[1] : place;
    var line = match ? match[2] : "1";
    var href = "vscode://file" + encodeURI(data.root.replace(/\/$/, "") + "/" + path) + ":" + line;
    return text + " <a href=\"" + esc(href) + "\">open in the editor</a>";
  }
  function copyBox(command) {
    return "<div class=\"copy\"><code>" + esc(command) + "</code><button type=\"button\" data-copy=\"" + esc(command) + "\">Copy</button></div>";
  }
  function noteHtml(note) {
    // Its slots as the source writes them: `{categories: …}` (or its one alarm category, from an older reader), `{entities: …}`.
    var categories = note.categories || (note.category ? [note.category] : []);
    var slots = (categories.length ? " {categories: " + esc(categories.join(", ")) + "}" : "") + (note.entities && note.entities.length ? " {entities: " + esc(note.entities.join(", ")) + "}" : "");
    return "<p class=\"note\"><span class=\"tag\">[" + esc(note.tag) + "]" + slots + "</span> <span class=\"text\">\u2018" + esc(note.words) + "\u2019</span> at " + placeHtml(note.place) + "</p>";
  }
  function factsHtml(facts) {
    var keys = Object.keys(facts || {});
    if (!keys.length) return "";
    var words = { palFiles: "PAL files", codeFiles: "code files", usedBy: "used by (files)", uses: "uses (files)", openItems: "open items", servedBy: "served by", casesTested: "cases tested", palMaps: "PAL maps" };
    return "<dl class=\"facts-list\">" + keys.map(function (key) { return "<dt>" + esc(words[key] || key) + "</dt><dd>" + esc(facts[key]) + "</dd>"; }).join("") + "</dl>";
  }
  function levelHtml(level) {
    var summary = (level.summary || []).map(function (line) {
      var at = line.indexOf(": pal-cli ");
      return at > 0 && /^(List|See|Open|Run|More)\b/.test(line) ? "<p>" + esc(line.slice(0, at + 1)) + "</p>" + copyBox(line.slice(at + 2)) : "<p>" + esc(line) + "</p>";
    }).join("");
    var next = (level.next || []).map(function (step) { return "<p>" + esc(step.label) + " (" + esc(step.what) + "):</p>" + copyBox(step.command); }).join("");
    return "<p>" + esc(level.question) + "</p>" + summary + "<h4>The same as text</h4>" + copyBox(level.command) + (next ? "<h4>Next step</h4>" + next : "");
  }
  function renderDetails() {
    var step = here();
    var level = step.level;
    var plan = state.picture || { level: level };
    var focus = step.focus;
    var node = focus ? nodeMap(level).get(focus) : null;
    var out = [];
    if (!node) {
      out.push("<h3>" + esc(level.title) + "</h3>" + levelHtml(level) + "<p class=\"kind\">Choose a row in the outline or a box in the diagram to see it here.</p>");
      $("details").innerHTML = out.join("");
      return;
    }
    var groups = groupMap(level);
    var states = shownStates(node, level, state.active);
    out.push("<h3>" + esc(node.label) + "</h3><p class=\"kind\">" + esc(node.kind) + (node.group && groups.get(node.group) ? " in " + esc(groups.get(node.group).label) : "") + "</p>");
    if (node.words) out.push("<p class=\"words\">\u201c" + esc(node.words) + "\u201d</p>");
    if (node.place) out.push("<p>at " + placeHtml(node.place) + "</p>");
    out.push(states.length ? "<div class=\"chips\" aria-label=\"States\">" + states.map(function (one) { var c = colourOf(colours, one); return "<span class=\"chip" + (c ? " " + c : "") + "\">" + esc(one) + "</span>"; }).join("") + "</div>" : "<p class=\"kind\">No state to report.</p>");
    out.push(factsHtml(node.facts));
    /* The refusals in its code no intent marks, and what its rows leave out (the calls that leave the project). */
    if ((node.refusals || []).length) out.push("<h4>Refuses here, no intent marked (" + node.refusals.length + ")</h4><ul>" + node.refusals.map(function (one) { return "<li><code>" + esc(one.text) + "</code> at " + placeHtml(one.place) + (one.kind ? " · " + esc(one.kind) : "") + "</li>"; }).join("") + "</ul>");
    (node.asides || []).forEach(function (line) { out.push("<p class=\"kind\">" + esc(line) + "</p>"); });
    if ((node.notes || []).length) out.push("<h4>Pinned notes (" + node.notes.length + ")</h4>" + node.notes.map(noteHtml).join(""));
    if (node.filing) out.push(filingHtml(node.filing, groups));
    if (node.storyLevel) out.push(storyHtml(node));
    /* The coloured links that touch it, in this level and in the picture's level, each with its reason. */
    var seen = new Set();
    var reasons = [];
    [level, plan.level].forEach(function (lvl) {
      var nodes = nodeMap(lvl);
      lvl.edges.forEach(function (edge) {
        if (edge.from !== node.id && edge.to !== node.id) return;
        var shown = shownLink(edge, lvl, state.active);
        if (!shown.states.length) return;
        var key = linkKey(edge);
        if (seen.has(key)) return;
        seen.add(key);
        var other = nodes.get(edge.from === node.id ? edge.to : edge.from);
        var c = strongest(colours, shown.states);
        reasons.push("<li><span class=\"" + (c ? "state-" + c : "") + "\">" + esc(shown.states.join(", ")) + "</span>: " + (edge.from === node.id ? "it " + esc(edge.kind) + " " : esc(edge.kind) + " from ") +
          (other ? "<button type=\"button\" class=\"linkish\" data-focus=\"" + esc(other.id) + "\">" + esc(other.label) + "</button>" : "") +
          (shown.reason ? "<br><span class=\"reason\">" + esc(shown.reason) + "</span>" : "") + (edge.place ? "<br>at " + placeHtml(edge.place) : "") + "</li>");
      });
    });
    if (reasons.length) out.push("<h4>Coloured links (" + reasons.length + ")</h4><ul>" + reasons.join("") + "</ul>");
    /* Its other links that have a place of their own (a call's line, a serves line, a marker), each opening there. */
    var placed = [];
    [level, plan.level].forEach(function (lvl) {
      var nodes = nodeMap(lvl);
      lvl.edges.forEach(function (edge) {
        if ((edge.from !== node.id && edge.to !== node.id) || !edge.place || seen.has(linkKey(edge))) return;
        seen.add(linkKey(edge));
        var other = nodes.get(edge.from === node.id ? edge.to : edge.from);
        placed.push("<li>" + (edge.from === node.id ? "it " + esc(edge.kind) + " " : esc(edge.kind) + " from ") +
          (other ? "<button type=\"button\" class=\"linkish\" data-focus=\"" + esc(other.id) + "\">" + esc(other.label) + "</button>" : "") + " at " + placeHtml(edge.place) + "</li>");
      });
    });
    if (placed.length) {
      var PLACED = 20;
      out.push("<h4>Links with a place (" + placed.length + ")</h4><ul>" + placed.slice(0, PLACED).join("") + "</ul>" +
        (placed.length > PLACED ? "<p class=\"kind\">" + (placed.length - PLACED) + " more; the same as text lists them all:</p>" + copyBox(level.command) : ""));
    }
    if (state.selectedLink !== null && state.layout && state.layout.links[state.selectedLink]) {
      var link = state.layout.links[state.selectedLink];
      out.push("<h4>Selected link</h4><p>" + esc(linkTitle(link, nodeMap(plan.level))) + "</p>" + (link.place ? "<p>at " + placeHtml(link.place) + "</p>" : ""));
    }
    /* Its command, and whether this page holds its own level. */
    var own = byCommand.get(node.open);
    out.push("<h4>Open it</h4>" + copyBox(node.open));
    if (editor && intentSlug(node)) out.push("<p><button type=\"button\" data-intent=\"" + esc(intentSlug(node)) + "\">Show in Decisions</button> (the editor's Decisions view, on this intent)</p>");
    if (own && own !== level) out.push("<p><button type=\"button\" data-open=\"" + esc(node.open) + "\">Open its level in this page</button> (or double-click its box, or Enter)</p>");
    else if (!own) out.push("<p class=\"kind\">This page does not hold what that command prints; run it for " + (node.kind === "symbol" ? "its callers and callees across files and what names it as a type." : "its own view.") + "</p>");
    /* The what-if of an intent: what a change to its words would reopen, from its own level when the page holds it. */
    if (node.kind === "intent") out.push(whatIfHtml(node, own));
    out.push("<details class=\"level\"><summary>This level: " + esc(level.title) + "</summary>" + levelHtml(level) + "</details>");
    $("details").innerHTML = out.join("");
  }
  /**
   * A node of the storyboard: its level in the stories, the stories above it, its roll-up (a story or a feature), and
   * where a decision is marked and tested, each place opening there.
   */
  function storyHtml(node) {
    var out = ["<h4>In the stories</h4><p>" + esc(node.storyLevel === "story" ? "a story" : node.storyLevel === "feature" ? (node.inStory ? "a feature" : "a feature in no story") : (node.inStory ? "a decision" : "a decision in no story")) +
      ((node.stories || []).length ? " of " + node.stories.map(function (one) { return "[" + esc(one) + "]"; }).join(", ") : "") + (typeof node.order === "number" ? " \u00b7 number " + node.order + " in its order" : "") + "</p>"];
    var r = node.rollup;
    if (r) {
      var parts = [[r.tested, "tested"], [r.agreed, "agreed"], [r.proposed, "proposed"], [r.openHuman, "open for the human"], [r.openAgent, "open for you"], [r.needsReview, "need review"], [r.unmarked, "not marked yet"], [r.doubts, "doubts"], [r.alarms, "security or vulnerability notes"]]
        .filter(function (one) { return one[0]; }).map(function (one) { return one[0] + " " + one[1]; });
      /* Decisions it shares with another story, as the text says them: at most two of those stories by name. */
      var s = r.shared, also = "";
      if (s) {
        var named = s.stories.slice(0, 2).map(function (one) { return "[" + one + "]"; }), rest = s.stories.length - named.length;
        also = " (" + s.decisions + " also in " + (rest ? named.join(", ") + " and " + rest + " more" : named.join(" and ")) + ")";
      }
      out.push("<p>" + r.decisions + (r.decisions === 1 ? " decision" : " decisions") + " beneath it" + esc(also) + (parts.length ? ": " + esc(parts.join(", ")) : "") + "</p>");
    }
    /* A story's two facts of its serves links, as the text says them, when they hold. */
    if (node.onlyDecisions) out.push("<p>no feature serves it: " + node.onlyDecisions + (node.onlyDecisions === 1 ? " decision serves" : " decisions serve") + " it directly</p>");
    if (node.alsoBeneath && node.alsoBeneath.length) {
      var held = node.alsoBeneath.slice(0, 2).map(function (one) { return "[" + one + "]"; }), more = node.alsoBeneath.length - held.length;
      out.push("<p>every decision beneath it is also beneath " + esc(more ? held.join(", ") + " and " + more + " more" : held.join(" and ")) + "</p>");
    }
    var e = node.enforced;
    if (e) {
      out.push("<h4>Enforced</h4><ul>" + (e.marked.length ? e.marked.map(function (place) { return "<li>marked at " + placeHtml(place) + "</li>"; }).join("") : "<li>no code is marked for it yet</li>") +
        e.tests.map(function (one) { return "<li>tested by " + esc(one.test) + " at " + placeHtml(one.place) + "</li>"; }).join("") + "</ul>");
    }
    return out.join("");
  }
  /** An intent's filing, each glossary entry with its title and words: its categories, its domains, its entities. */
  function filingHtml(filing, groups) {
    var entry = function (id, tail) {
      var group = groups.get(id);
      return "<li><strong>" + esc(group ? group.label : id.slice(id.indexOf(":") + 1)) + "</strong>" + (tail ? " " + tail : "") + (group && group.description ? "<br><span class=\"reason\">" + esc(group.description) + "</span>" : "") + "</li>";
    };
    var out = ["<h4>Filed under</h4><ul>"];
    filing.categories.forEach(function (name) { out.push(entry("category:" + name, "(category, its own)")); });
    filing.through.forEach(function (one) { out.push(entry("category:" + one.category, "(category, through what it serves: " + esc("[" + one.via + "]") + ")")); });
    filing.domains.forEach(function (one) { out.push(entry("domain:" + one.domain, one.how === "own" ? "(domain, by its own categories)" : "(domain, through what it serves)")); });
    filing.entities.forEach(function (one) { out.push(entry("entity:" + one.name, one.how === "stated" ? "(entity, written on it)" : "(entity, named in its marked code" + (one.at ? " at " + placeHtml(one.at.file + ":" + one.at.line) : "") + ")")); });
    out.push("</ul>");
    return out.join("");
  }
  function whatIfHtml(node, own) {
    var rows = own && own.whatIf;
    if (!rows) {
      var command = "pal-cli survey --view intents " + shellWord("!" + node.label.replace(/^\[|\]$/g, ""));
      return "<h4>What a change to its words would reopen</h4><p>Not in this page. As text:</p>" + copyBox(command);
    }
    var on = state.active && state.active.command === own.command;
    var out = "<h4>What a change to its words would reopen</h4><p><button type=\"button\" class=\"whatif-toggle\" aria-pressed=\"" + !!on + "\" data-whatif=\"" + esc(own.command) + "\">" +
      (on ? "Stop showing what it would reopen" : "Show what a change to its words would reopen") + "</button></p>";
    if (!on) return out + "<p class=\"kind\">" + rows.length + " rows: the review's own rules, each named; nothing is changed by this.</p>";
    var nodes = nodeMap(own);
    ["for the human", "for you", "to look at"].forEach(function (owner) {
      var mine = rows.filter(function (row) { return row.owner === owner; });
      if (!mine.length) { out += "<p><span class=\"owner\">" + esc(owner) + "</span>: none</p>"; return; }
      out += "<p><span class=\"owner\">" + esc(owner) + "</span> (" + mine.length + ")</p><ul>" + mine.map(function (row) {
        var target = nodes.get(row.node);
        return "<li><button type=\"button\" class=\"linkish\" data-focus=\"" + esc(row.node) + "\" data-in=\"" + esc(own.command) + "\">" + esc(target ? target.label : row.node) + "</button>" +
          (target && target.place ? " at " + placeHtml(target.place) : "") + "<br><span class=\"reason\">" + esc(row.reason) + "</span><br><span class=\"kind\">the rule: " + esc(row.rule) + "</span></li>";
      }).join("") + "</ul>";
    });
    return out;
  }
  function shellWord(value) { return /^[\w@./:=-]+$/.test(value) ? value : "'" + value.replace(/'/g, "'\\''") + "'"; }
  $("details").addEventListener("click", function (event) {
    var copy = event.target.closest("[data-copy]");
    if (copy) { copyText(copy.getAttribute("data-copy"), copy); return; }
    var at = event.target.closest("[data-place]");
    if (at && editor) { editor.postMessage({ open: at.getAttribute("data-place") }); announce("Opening " + at.getAttribute("data-place") + " in the editor"); return; }
    var intent = event.target.closest("[data-intent]");
    if (intent && editor) { editor.postMessage({ intent: intent.getAttribute("data-intent") }); return; }
    var opener = event.target.closest("[data-open]");
    if (opener) { open(byCommand.get(opener.getAttribute("data-open"))); return; }
    var toggleWhatIf = event.target.closest("[data-whatif]");
    if (toggleWhatIf) { setWhatIf(byCommand.get(toggleWhatIf.getAttribute("data-whatif"))); return; }
    var target = event.target.closest("[data-focus]");
    if (target) {
      var id = target.getAttribute("data-focus");
      var inLevel = target.getAttribute("data-in");
      if (nodeMap(here().level).has(id)) focusNode(id);
      else if (inLevel && byCommand.get(inLevel)) open(byCommand.get(inLevel), id);
      else if (state.picture && nodeMap(state.picture.level).has(id)) open(state.picture.level, id);
    }
  });
  $("whatif-banner").addEventListener("click", function (event) { if (event.target.closest("[data-whatif-off]")) setWhatIf(null); });
  function setWhatIf(level) {
    if (!level || (state.active && state.active.command === level.command)) { state.active = null; render(); announce("Stopped showing what a change would reopen"); return; }
    var centre = level.picture.centre;
    state.active = { command: level.command, rows: level.whatIf, marks: whatIfMarks(level.whatIf), centre: centre, label: nodeMap(level).get(centre).label };
    render();
    announce("Showing what a change to the words of " + state.active.label + " would reopen: " + level.whatIf.length + " rows");
  }
  function copyText(text, button) {
    var done = function () { button.textContent = "Copied"; announce("Copied: " + text); setTimeout(function () { button.textContent = "Copy"; }, 1500); };
    var fallback = function () {
      var area = document.createElement("textarea");
      area.value = text; area.setAttribute("readonly", ""); area.style.position = "fixed"; area.style.opacity = "0";
      document.body.appendChild(area); area.select();
      try { document.execCommand("copy"); done(); } catch (e) { announce("Select the command and copy it"); }
      document.body.removeChild(area);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
  }

  /* ---- limits ---- */
  function renderLimits() {
    var level = here().level;
    var lines = (level.limits || []).map(function (line) { return "<p>" + esc(line) + "</p>"; }).concat((data.notes || []).map(function (line) { return "<p>" + esc(line) + "</p>"; }));
    $("limits").innerHTML = lines.length ? "<p><strong>LIMITS</strong></p>" + lines.join("") : "";
  }

  function announce(text) { $("status").textContent = text; }

  /* One pass over every pane; the keyboard stays where it was (the outline row under the cursor, or the diagram box). */
  function render() {
    var active = document.activeElement;
    var inOutline = active && $("outline-tree").contains(active);
    var inDiagram = active && $("diagram").contains(active) ? active.getAttribute("data-node") : null;
    renderTrail();
    renderDiagram();
    renderOutline();
    renderDetails();
    renderLimits();
    if (inOutline) focusCursor();
    else if (inDiagram) { var box = $("diagram").querySelector(".box[data-node=\"" + cssEscape(inDiagram) + "\"]"); if (box) box.focus(); }
    report();
  }

  /* ---- the editor's panel: where the page is, said after each change; taken back when the panel loads it again ---- */
  var booted = false;
  var PANES = ["outline-tree", "diagram", "details"];
  function report() {
    if (!editor || !booted) return;
    editor.postMessage({ state: {
      trail: state.trail.map(function (step) { return step.level.command; }),
      focus: here().focus || null,
      whatIf: state.active ? state.active.command : null,
      scroll: PANES.map(function (id) { return [$(id).scrollLeft, $(id).scrollTop]; }),
    } });
  }
  function restore(saved) {
    var back = restoredTrail(levels[0], byCommand, saved.trail, saved.focus);
    state.trail = back.trail;
    state.fold = null;
    state.cursor = null;
    state.selectedLink = null;
    state.found = state.query ? searchMatches(here().level, state.query) : null;
    var whatIf = saved.whatIf === true ? levels[0] : saved.whatIf ? byCommand.get(saved.whatIf) : null;
    state.active = null;
    if (whatIf && whatIf.whatIf && whatIf.picture.centre) {
      state.active = { command: whatIf.command, rows: whatIf.whatIf, marks: whatIfMarks(whatIf.whatIf), centre: whatIf.picture.centre, label: nodeMap(whatIf).get(whatIf.picture.centre).label };
    }
    render();
    /* The panes' scroll comes back only where the focus did: else the page shows the level as it opens. */
    if (back.focusKept && saved.scroll) PANES.forEach(function (id, index) { var at = saved.scroll[index]; if (at) { $(id).scrollLeft = at[0]; $(id).scrollTop = at[1]; } });
    report();
  }
  render();
  if (editor) {
    global.addEventListener("message", function (event) {
      var message = event.data;
      if (message && typeof message === "object" && message.restore && typeof message.restore === "object") restore(message.restore);
    });
    var scrolled = null;
    PANES.forEach(function (id) { $(id).addEventListener("scroll", function () { clearTimeout(scrolled); scrolled = setTimeout(report, 200); }); });
    booted = true;
    editor.postMessage({ ready: true });
  }
})(typeof window !== "undefined" ? window : globalThis);
