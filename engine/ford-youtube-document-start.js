(function (rules) {
  'use strict';
  if (self !== top || !['m.youtube.com', 'www.youtube.com'].includes(location.hostname)) return;

  // Only prefer H.264 when this WebView actually supports it.
  var source = window.MediaSource;
  var supports = source && source.isTypeSupported;
  if (supports && supports.call(source, 'video/mp4; codecs="avc1.42001E"')) {
    var alternate = /\b(?:vp8|vp9|vp09|av01|av1)\b/i;
    source.isTypeSupported = function (type) {
      return !alternate.test(type) && supports.apply(this, arguments);
    };
    var canPlay = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return alternate.test(type) ? '' : canPlay.apply(this, arguments);
    };
  }

  var session = navigator.mediaSession;
  if (session && typeof session.setActionHandler === 'function') {
    var setActionHandler = session.setActionHandler;
    session.setActionHandler = function (action, handler) {
      if (typeof handler !== 'function' || (action !== 'play' && action !== 'pause')) {
        return setActionHandler.call(this, action, handler);
      }
      return setActionHandler.call(this, action, function (details) {
        var host = window.FordYoutubePlayback;
        if (host) return host.setPlaying(action === 'play');
        return handler.call(this, details);
      });
    };
  }

  var parse = JSON.parse;
  var hasOwn = Object.prototype.hasOwnProperty;
  function split(path) { return path.split('.'); }
  var keys = (rules.prune || []).map(split);

  function values(node) {
    return Object.keys(node).map(function (name) { return node[name]; });
  }
  function exists(node, path, index) {
    for (var i = index; i < path.length; i++) {
      if (!node || typeof node !== 'object') return false;
      if (path[i] === '[]' || path[i] === '[-]') {
        return values(node).some(function (item) { return exists(item, path, i + 1); });
      }
      if (!hasOwn.call(node, path[i])) return false;
      node = node[path[i]];
    }
    return true;
  }
  // uBlock Origin path semantics: [] visits every item, [-] drops the items the rest of the path matches.
  function prunePath(node, path, index) {
    if (!node || typeof node !== 'object') return;
    var part = path[index];
    if (part === '[-]') {
      if (!Array.isArray(node)) return;
      for (var i = node.length - 1; i >= 0; i--) if (exists(node[i], path, index + 1)) node.splice(i, 1);
      return;
    }
    if (part === '[]') {
      values(node).forEach(function (item) { prunePath(item, path, index + 1); });
      return;
    }
    if (!hasOwn.call(node, part)) return;
    if (index === path.length - 1) Reflect.deleteProperty(node, part);
    else prunePath(node[part], path, index + 1);
  }
  function prune(object, paths) {
    (paths || keys).forEach(function (path) { prunePath(object, path, 0); });
    return object;
  }
  if (keys.length) JSON.parse = function (text, reviver) { return prune(parse.apply(this, arguments)); };

  var fetchRules = (rules.fetchPrune || []).map(function (rule) {
    var matches;
    if (rule.url.regex) {
      var pattern;
      try { pattern = new RegExp(rule.url.source); }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return null;
      }
      matches = function (url) { return pattern.test(url); };
    } else {
      matches = function (url) { return url.indexOf(rule.url.source) !== -1; };
    }
    return { paths: rule.paths.map(split), matches: matches };
  }).filter(Boolean);

  // uBlock Origin's "set, name.key, undefined": strip the key whenever the page assigns the object.
  var constants = {};
  (rules.setUndefined || []).forEach(function (path) {
    var parts = path.split('.');
    (constants[parts[0]] = constants[parts[0]] || []).push(parts[1]);
  });
  Object.keys(constants).forEach(function (root) {
    var names = constants[root];
    function clean(object) {
      if (object && typeof object === 'object') {
        names.forEach(function (name) { Reflect.deleteProperty(object, name); });
      }
      return object;
    }
    var value = clean(window[root]);
    try {
      Object.defineProperty(window, root, {
        configurable: true,
        enumerable: true,
        get: function () { return value; },
        set: function (next) { value = clean(next); },
      });
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  });

  function sameOrigin(url) {
    try {
      var target = new URL(url, location.href);
      return target.origin === location.origin ? target : null;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return null;
    }
  }
  function responseRules(url) {
    var target = sameOrigin(url);
    if (!target) return null;
    var path = /^\/youtubei\/v1\/(player|get_watch)$/.test(target.pathname) ? target.pathname : '';
    var matched = fetchRules.filter(function (rule) { return rule.matches(target.href); });
    return path || matched.length ? { path: path, rules: matched } : null;
  }
  function edit(object, applied) {
    applied.rules.forEach(function (rule) { prune(object, rule.paths); });
    var path = applied.path;
    if (!path) return object;
    prune(object);
    if (!path.endsWith('/get_watch')) return object;
    var pruneSections = rules.mobileSections && location.hostname === 'm.youtube.com';
    var watchKeys = rules.watchKeys || [];
    if (!watchKeys.length && !pruneSections) return object;
    var queue = [object];
    for (var i = 0; i < queue.length && i < 20000; i++) {
      var node = queue[i];
      if (!node || typeof node !== 'object') continue;
      watchKeys.forEach(function (name) { delete node[name]; });
      var section = pruneSections && node.itemSectionRenderer;
      if (section && Array.isArray(section.contents)) {
        section.contents = section.contents.filter(function (entry) {
          return !entry || !hasOwn.call(entry, 'adSlotRenderer');
        });
      }
      Object.keys(node).forEach(function (name) {
        if (queue.length < 20000 && node[name] && typeof node[name] === 'object') queue.push(node[name]);
      });
    }
    return object;
  }
  var responseJson = Response.prototype.json;
  Response.prototype.json = function () {
    var applied = responseRules(this.url);
    var result = responseJson.apply(this, arguments);
    return applied ? result.then(function (body) { return edit(body, applied); }) : result;
  };
  var responseText = Response.prototype.text;
  Response.prototype.text = function () {
    var applied = responseRules(this.url);
    var result = responseText.apply(this, arguments);
    if (!applied) return result;
    return result.then(function (body) {
      if (!/^\s*[\[{]/.test(body)) return body;
      try { return JSON.stringify(edit(parse(body), applied)); }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        console.warn('Ford video: response was not valid JSON');
        return body;
      }
    });
  };
})(/* FORD_FILTER_RULES */);
