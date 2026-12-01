/* Love Bistro site runtime: renders the page templates and keeps interactive parts live.
   Supports {{holes}}, <sc-for>, <sc-if>, <dc-import>, and onClick/onChange/onInput handlers. */
(function (global) {
  'use strict';

  class DCLogic {
    constructor(props) { this.props = props || {}; this.state = {}; }
    setState(update) {
      const u = typeof update === 'function' ? update(this.state) : update;
      Object.assign(this.state, u);
      if (this.__root) this.__root.schedule();
    }
    forceUpdate() { if (this.__root) this.__root.schedule(); }
  }

  const registry = {};
  function define(name, factory) { registry[name] = { factory: factory, cls: null }; }
  function classOf(name) {
    const r = registry[name];
    if (!r) throw new Error('Unknown component ' + name);
    if (!r.cls) r.cls = r.factory(DCLogic);
    return r.cls;
  }

  const HOLE = /\{\{\s*([^}]+?)\s*\}\}/g;
  const WHOLE = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/;

  function lookup(path, scope) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    if (/^(['"]).*\1$/.test(path)) return path.slice(1, -1);
    const parts = path.split('.');
    let v = scope;
    for (const p of parts) {
      if (v == null) return undefined;
      v = v[p];
    }
    return v;
  }
  const str = (v) => (v == null || v === false ? '' : String(v));
  const interp = (text, scope) => text.replace(HOLE, (_, p) => str(lookup(p, scope)));
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

  function Root(container, name, props, doc) {
    this.container = container;
    this.doc = doc || container.ownerDocument;
    this.instances = new Map();
    this.pending = false;
    this.name = name;
    this.props = props || {};
  }
  Root.prototype.instance = function (key, name, props) {
    let inst = this.instances.get(key);
    const Cls = classOf(name);
    if (!inst) {
      inst = new Cls(props);
      if (!inst.state) inst.state = {};
      inst.__root = this;
      this.instances.set(key, inst);
    } else {
      inst.props = props;
    }
    return inst;
  };
  Root.prototype.schedule = function () {
    if (this.pending) return;
    this.pending = true;
    const self = this;
    (global.requestAnimationFrame || setTimeout)(function () { self.pending = false; self.render(); });
  };
  Root.prototype.render = function () {
    const active = this.doc.activeElement;
    const focusPath = active && this.container.contains(active) ? pathOf(this.container, active) : null;
    const sel = focusPath && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
    const frag = this.renderComponent('root', this.name, this.props);
    this.container.replaceChildren(frag);
    if (focusPath) {
      const el = nodeAt(this.container, focusPath);
      if (el && el.focus) {
        el.focus();
        if (sel && el.setSelectionRange) { try { el.setSelectionRange(sel[0], sel[1]); } catch (e) { /* not a text field */ } }
      }
    }
  };
  Root.prototype.renderComponent = function (key, name, props) {
    const inst = this.instance(key, name, props);
    const vals = inst.renderVals ? inst.renderVals() : {};
    const tpl = this.doc.getElementById('tpl-' + name);
    const frag = tpl.content.cloneNode(true);
    this.process(frag, vals, key);
    return frag;
  };
  Root.prototype.process = function (node, scope, key) {
    const kids = Array.from(node.childNodes);
    for (const child of kids) this.processNode(child, scope, key);
  };
  Root.prototype.processNode = function (el, scope, key) {
    if (el.nodeType === 3) {
      if (el.nodeValue.indexOf('{{') >= 0) el.nodeValue = interp(el.nodeValue, scope);
      return;
    }
    if (el.nodeType !== 1) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'sc-for') {
      const list = lookup(el.getAttribute('list').replace(WHOLE, '$1'), scope) || [];
      const as = el.getAttribute('as') || 'item';
      const out = this.doc.createDocumentFragment();
      list.forEach((item, i) => {
        const s = Object.create(scope);
        s[as] = item; s.$index = i;
        const block = this.doc.createDocumentFragment();
        for (const c of Array.from(el.childNodes)) block.appendChild(c.cloneNode(true));
        this.process(block, s, key + '/' + i);
        out.appendChild(block);
      });
      el.replaceWith(out);
      return;
    }
    if (tag === 'sc-if') {
      const v = lookup(el.getAttribute('value').replace(WHOLE, '$1'), scope);
      if (v) {
        const block = this.doc.createDocumentFragment();
        for (const c of Array.from(el.childNodes)) block.appendChild(c);
        this.process(block, scope, key);
        el.replaceWith(block);
      } else {
        el.remove();
      }
      return;
    }
    if (tag === 'dc-import') {
      const name = el.getAttribute('name');
      const props = {};
      for (const a of Array.from(el.attributes)) {
        if (a.name === 'name' || a.name.indexOf('hint-') === 0) continue;
        const m = a.value.match(WHOLE);
        props[camel(a.name)] = m ? lookup(m[1], scope) : a.value;
      }
      el.replaceWith(this.renderComponent(key + '>' + name, name, props));
      return;
    }
    let valueProp;
    for (const a of Array.from(el.attributes)) {
      if (a.value.indexOf('{{') < 0) continue;
      const m = a.value.match(WHOLE);
      if (/^on[A-Z]/.test(a.name) || /^on[a-z]+$/.test(a.name) && m) {
        el.removeAttribute(a.name);
        const fn = m ? lookup(m[1], scope) : null;
        if (typeof fn === 'function' && el.addEventListener) {
          const ev = a.name.slice(2).toLowerCase();
          el.addEventListener(ev === 'change' && el.tagName === 'INPUT' && el.type !== 'checkbox' ? 'input' : ev, fn);
        }
        continue;
      }
      if (m) {
        const v = lookup(m[1], scope);
        if (a.name === 'value' && /^(SELECT|INPUT|TEXTAREA)$/.test(el.tagName)) { valueProp = v; el.removeAttribute('value'); continue; }
        if (v === false || v == null) el.removeAttribute(a.name);
        else el.setAttribute(a.name, v === true ? '' : String(v));
      } else {
        el.setAttribute(a.name, interp(a.value, scope));
      }
    }
    this.process(el, scope, key);
    if (valueProp !== undefined) {
      if (el.tagName === 'SELECT') {
        for (const o of Array.from(el.querySelectorAll('option'))) {
          if ((o.getAttribute('value') || o.textContent) === String(valueProp)) o.setAttribute('selected', '');
          else o.removeAttribute('selected');
        }
      } else {
        el.setAttribute('value', str(valueProp));
      }
      try { el.value = str(valueProp); } catch (e) { /* server render */ }
    }
  };

  function pathOf(root, node) {
    const p = [];
    while (node && node !== root) { p.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node)); node = node.parentNode; }
    return p;
  }
  function nodeAt(root, path) {
    let n = root;
    for (const i of path) { n = n && n.childNodes[i]; }
    return n;
  }

  function mount(container, name, props, doc) {
    const r = new Root(container, name, props, doc);
    r.render();
    return r;
  }

  const api = { DCLogic: DCLogic, define: define, mount: mount };
  global.LB = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
