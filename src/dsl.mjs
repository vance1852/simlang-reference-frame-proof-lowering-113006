// 参考系语言的词法与语法分析。
// 声明式语言，分号结尾：
//   frame <id> [in <parent> <mount>*] [at fit=<n>];
//   shared <id> [in [<lo>,<hi>]];
//   param <id> in [<lo>,<hi>];
//   point <id> in <frame> (<x>,<y>);
//   vector <id> in <frame> (<x>,<y>);
//   observe <expr> [- <expr>] [norm];
// mount 为 shift (e,e) 或 turn e，可任意串联。表达式支持 frameName(expr) 嵌套。
// 旧版 program.txt（无 turn、无 param、无 fit 缺省）全部合法。

const TOKEN_RE = new RegExp(
  [
    String.raw`(?<ws>\s+)`,
    String.raw`(?<comment>//[^\n]*)`,
    String.raw`(?<number>-?\d+(?:\.\d+)?)`,
    String.raw`(?<ident>[A-Za-z_][A-Za-z0-9_]*)`,
    String.raw`(?<punct>[(),;=.\-\[\]+])`,
  ].join('|'),
  'gy',
);

const KEYWORDS = new Set(['frame', 'in', 'shared', 'param', 'point', 'vector', 'observe', 'norm', 'at', 'fit', 'project']);

function tokenize(source) {
  const tokens = [];
  let line = 1;
  let col = 1;
  let lastIndex = 0;
  while (lastIndex < source.length) {
    TOKEN_RE.lastIndex = lastIndex;
    const m = TOKEN_RE.exec(source);
    if (!m || m.index !== lastIndex) {
      const near = source.slice(lastIndex, lastIndex + 16);
      throw new Error(`词法错误 第${line}行 第${col}列 靠近 ${JSON.stringify(near)}`);
    }
    lastIndex = m.index + m[0].length;
    const text = m[0];
    if (m.groups.ws || m.groups.comment) {
      for (const ch of text) {
        if (ch === '\n') { line += 1; col = 1; } else col += 1;
      }
      continue;
    }
    const span = { line, col };
    if (m.groups.number !== undefined) tokens.push({ kind: 'number', value: Number(text), span });
    else if (m.groups.ident !== undefined) {
      tokens.push({ kind: KEYWORDS.has(text) ? text : 'ident', value: text, span });
    } else tokens.push({ kind: text, value: text, span });
    col += text.length;
  }
  return tokens;
}

export function parseProgram(sourceText) {
  const tokens = tokenize(sourceText);
  let pos = 0;
  const at = () => tokens[pos];
  const take = (kind) => {
    const t = at();
    if (!t || t.kind !== kind) {
      throw new Error(`语法错误：期望 ${kind}，实际 ${t ? t.kind + '(' + t.value + ')' : '结束'} ${t ? `第${t.span.line}行` : ''}`);
    }
    pos += 1;
    return t;
  };
  const accept = (kind) => (at() && at().kind === kind ? (pos += 1, tokens[pos - 1]) : undefined);

  function parseExpression() {
    // expr := term ( '-' term )*
    let left = parseTerm();
    while (accept('-') || accept('+')) {
      const op = tokens[pos - 1].kind === '-' ? 'minus' : 'plus';
      left = { kind: op, left, right: parseTerm() };
    }
    return left;
  }

  function parseTerm() {
    const t = at();
    if (t && t.kind === 'number') {
      pos += 1;
      return { kind: 'literal', value: t.value };
    }
    if (!t || t.kind !== 'ident') throw new Error(`语法错误：期望标识符或数字，实际 ${t ? t.value : '结束'}`);
    pos += 1;
    if (accept('(')) {
      // 单参数是嵌套帧投影 world(p)；逗号分隔的多参数是坐标对 world(x,y)
      const args = [parseExpression()];
      while (accept(',')) args.push(parseExpression());
      take(')');
      return { kind: 'apply', frame: t.value, args, nested: args.length === 1 };
    }
    return { kind: 'ref', name: t.value };
  }

  function parsePair() {
    take('(');
    const x = parseExpression();
    take(',');
    const y = parseExpression();
    take(')');
    return [x, y];
  }

  function parseFit() {
    if (!accept('at')) return 1;
    take('fit');
    take('=');
    return take('number').value;
  }

  function parseMount() {
    const kw = take('ident' /* 占位，下面按值判断 */);
    if (kw.value === 'shift') return { kind: 'shift', xy: parsePair() };
    if (kw.value === 'turn') return { kind: 'turn', angle: parseExpression() };
    throw new Error(`语法错误：未知安装边 ${kw.value}（第${kw.span.line}行）`);
  }

  const ir = { frames: [], params: [], points: [], vectors: [], observations: [] };

  while (at()) {
    const head = take(at().kind).kind;
    if (head === 'frame') {
      const name = take('ident').value;
      let parent = null;
      const mounts = [];
      if (accept('in')) {
        parent = take('ident').value;
        while (at() && (at().kind === 'ident') && (at().value === 'shift' || at().value === 'turn')) {
          mounts.push(parseMount());
        }
      }
      const fit = parseFit();
      take(';');
      ir.frames.push({ name, parent, mounts, fit });
    } else if (head === 'shared' || head === 'param') {
      const scope = head;
      const name = take('ident').value;
      let range = null;
      if (accept('in')) {
        take('[');
        const lo = take('number').value;
        take(',');
        const hi = take('number').value;
        take(']');
        range = [lo, hi];
      }
      take(';');
      ir.params.push({ name, range, scope });
    } else if (head === 'point' || head === 'vector') {
      const kind = head;
      const name = take('ident').value;
      take('in');
      const frame = take('ident').value;
      const xy = parsePair();
      take(';');
      ir[kind === 'point' ? 'points' : 'vectors'].push({ name, frame, xy });
    } else if (head === 'observe') {
      let expr;
      if (accept('project')) {
        const f = take('ident');
        take('(');
        const inner = parseExpression();
        take(')');
        expr = { kind: 'project', frame: f.value, inner };
      } else expr = parseExpression();
      const useNorm = Boolean(accept('norm'));
      take(';');
      ir.observations.push({ expr, norm: useNorm });
    } else {
      throw new Error(`语法错误：无法识别的声明开头 ${head}`);
    }
  }
  return ir;
}
