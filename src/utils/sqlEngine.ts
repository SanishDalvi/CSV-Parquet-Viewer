import type {
  CellValue,
  ColumnSchema,
  LogicalColumnType,
  SerializedCell,
  TableRow,
} from '../readers/types';
import { formatCellValue, isNullish, serializeCellForTransport } from './tableEngine';

type TokenType =
  | 'IDENT'
  | 'NUMBER'
  | 'STRING'
  | 'OP'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'STAR'
  | 'SEMI'
  | 'EOF';

interface Token {
  type: TokenType;
  value: string;
  quoted?: boolean;
  pos: number;
}

export type SqlResult = {
  columns: ColumnSchema[];
  rows: Array<{ sourceIndex: number; cells: SerializedCell[] }>;
  rowCount: number;
  elapsedMs: number;
  sql: string;
};

type Expr =
  | { kind: 'literal'; value: CellValue }
  | { kind: 'ident'; name: string }
  | { kind: 'unary'; op: '-' | 'NOT'; expr: Expr }
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'isNull'; expr: Expr; negated: boolean }
  | { kind: 'between'; expr: Expr; low: Expr; high: Expr; negated: boolean }
  | { kind: 'in'; expr: Expr; list: Expr[]; negated: boolean }
  | { kind: 'like'; expr: Expr; pattern: Expr; negated: boolean; insensitive: boolean }
  | { kind: 'agg'; fn: AggFn; arg: Expr | '*'; distinct: boolean; raw: string };

type AggFn = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';

interface SelectItem {
  star?: boolean;
  expr?: Expr;
  alias?: string;
}

interface OrderItem {
  expr: Expr;
  dir: 'asc' | 'desc';
}

interface SelectStatement {
  distinct: boolean;
  items: SelectItem[];
  from?: string;
  where?: Expr;
  groupBy: Expr[];
  having?: Expr;
  orderBy: OrderItem[];
  limit?: number;
  offset: number;
}

const AGG_NAMES = new Set<string>(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Single-line SQL comment: -- ...
    if (ch === '-' && input[i + 1] === '-') {
      while (i < len && input[i] !== '\n') i++;
      continue;
    }

    // Block SQL comment: /* ... */
    if (ch === '/' && input[i + 1] === '*') {
      i += 2;
      while (i < len && !(input[i] === '*' && input[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      const start = i++;
      let str = '';
      while (i < len) {
        if (input[i] === "'") {
          if (input[i + 1] === "'") {
            str += "'";
            i += 2;
            continue;
          }
          i++;
          tokens.push({ type: 'STRING', value: str, pos: start });
          str = '__DONE__';
          break;
        }
        str += input[i++];
      }
      if (str !== '__DONE__') {
        throw new Error(`Unterminated string literal at position ${start}.`);
      }
      continue;
    }

    // Quoted identifiers: "col", `col`, [col]
    if (ch === '"' || ch === '`' || ch === '[') {
      const start = i++;
      const close = ch === '[' ? ']' : ch;
      let name = '';
      let closed = false;
      while (i < len) {
        if (input[i] === close) {
          if (close === '"' && input[i + 1] === '"') {
            name += '"';
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        name += input[i++];
      }
      if (!closed) {
        throw new Error(`Unterminated identifier starting at position ${start}.`);
      }
      tokens.push({ type: 'IDENT', value: name, quoted: true, pos: start });
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
      const start = i;
      while (i < len && /[0-9]/.test(input[i])) i++;
      if (input[i] === '.' && /[0-9]/.test(input[i + 1] ?? '')) {
        i++;
        while (i < len && /[0-9]/.test(input[i])) i++;
      }
      if ((input[i] === 'e' || input[i] === 'E') && /[0-9+-]/.test(input[i + 1] ?? '')) {
        i++;
        if (input[i] === '+' || input[i] === '-') i++;
        while (i < len && /[0-9]/.test(input[i])) i++;
      }
      tokens.push({ type: 'NUMBER', value: input.slice(start, i), pos: start });
      continue;
    }

    // Two-character operators
    const two = input.slice(i, i + 2);
    if (two === '!=' || two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ type: 'OP', value: two === '<>' ? '!=' : two, pos: i });
      i += 2;
      continue;
    }

    // Single-character punctuation & operators
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: ch, pos: i++ });
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ch, pos: i++ });
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ch, pos: i++ });
      continue;
    }
    if (ch === '*') {
      tokens.push({ type: 'STAR', value: ch, pos: i++ });
      continue;
    }
    if (ch === ';') {
      tokens.push({ type: 'SEMI', value: ch, pos: i++ });
      continue;
    }
    if ('=<>+-/%'.includes(ch)) {
      tokens.push({ type: 'OP', value: ch, pos: i++ });
      continue;
    }

    // Bare identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(input[i])) i++;
      tokens.push({ type: 'IDENT', value: input.slice(start, i), pos: start });
      continue;
    }

    throw new Error(`Unexpected character "${ch}" at position ${i}.`);
  }

  tokens.push({ type: 'EOF', value: '', pos: len });
  return tokens;
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[this.pos + offset] ?? this.tokens[this.tokens.length - 1];
  }

  private next(): Token {
    const t = this.peek();
    this.pos++;
    return t;
  }

  private matchKeyword(kw: string): boolean {
    const t = this.peek();
    if (t.type === 'IDENT' && !t.quoted && t.value.toUpperCase() === kw) {
      this.pos++;
      return true;
    }
    return false;
  }

  private isKeyword(kw: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.type === 'IDENT' && !t.quoted && t.value.toUpperCase() === kw;
  }

  private expectKeyword(kw: string): void {
    if (!this.matchKeyword(kw)) {
      const t = this.peek();
      throw new Error(`Expected keyword ${kw}, got "${t.value || 'end of query'}" at position ${t.pos}.`);
    }
  }

  private expect(type: TokenType, label?: string): Token {
    const t = this.peek();
    if (t.type !== type) {
      throw new Error(`Expected ${label ?? type}, got "${t.value || 'end of query'}" at position ${t.pos}.`);
    }
    return this.next();
  }

  parseSelect(): SelectStatement {
    this.expectKeyword('SELECT');
    const distinct = this.matchKeyword('DISTINCT');

    const items: SelectItem[] = [];
    do {
      if (this.peek().type === 'STAR') {
        this.next();
        items.push({ star: true });
      } else {
        const expr = this.parseExpr();
        let alias: string | undefined;
        if (this.matchKeyword('AS')) {
          alias = this.parseAlias();
        } else if (
          this.peek().type === 'IDENT' &&
          !this.isAnyClauseKeyword(this.peek())
        ) {
          alias = this.next().value;
        }
        items.push({ expr, alias });
      }
    } while (this.peek().type === 'COMMA' && this.next());

    let from: string | undefined;
    if (this.matchKeyword('FROM')) {
      const t = this.peek();
      if (t.type === 'IDENT' || t.type === 'STRING') {
        from = this.next().value;
        // Skip optional table alias (e.g. FROM data d)
        if (this.matchKeyword('AS')) {
          this.parseAlias();
        } else if (this.peek().type === 'IDENT' && !this.isAnyClauseKeyword(this.peek())) {
          this.next();
        }
      } else {
        throw new Error(`Expected table name after FROM at position ${t.pos}.`);
      }
    }

    const where = this.matchKeyword('WHERE') ? this.parseExpr() : undefined;

    const groupBy: Expr[] = [];
    if (this.matchKeyword('GROUP')) {
      this.expectKeyword('BY');
      do {
        groupBy.push(this.parseExpr());
      } while (this.peek().type === 'COMMA' && this.next());
    }

    const having = this.matchKeyword('HAVING') ? this.parseExpr() : undefined;

    const orderBy: OrderItem[] = [];
    if (this.matchKeyword('ORDER')) {
      this.expectKeyword('BY');
      do {
        const expr = this.parseExpr();
        let dir: 'asc' | 'desc' = 'asc';
        if (this.matchKeyword('ASC')) {
          dir = 'asc';
        } else if (this.matchKeyword('DESC')) {
          dir = 'desc';
        }
        orderBy.push({ expr, dir });
      } while (this.peek().type === 'COMMA' && this.next());
    }

    let limit: number | undefined;
    if (this.matchKeyword('LIMIT')) {
      const numTok = this.expect('NUMBER', 'number after LIMIT');
      limit = Math.max(0, Math.floor(Number(numTok.value)));
    }

    let offset = 0;
    if (this.matchKeyword('OFFSET')) {
      const numTok = this.expect('NUMBER', 'number after OFFSET');
      offset = Math.max(0, Math.floor(Number(numTok.value)));
    }

    if (this.peek().type === 'SEMI') {
      this.next();
    }
    if (this.peek().type !== 'EOF') {
      const t = this.peek();
      throw new Error(`Unexpected token "${t.value}" at position ${t.pos}.`);
    }

    return { distinct, items, from, where, groupBy, having, orderBy, limit, offset };
  }

  private parseAlias(): string {
    const t = this.peek();
    if (t.type === 'IDENT' || t.type === 'STRING') {
      return this.next().value;
    }
    throw new Error(`Expected alias name at position ${t.pos}.`);
  }

  private isAnyClauseKeyword(t: Token): boolean {
    if (t.type !== 'IDENT' || t.quoted) return false;
    return [
      'FROM',
      'WHERE',
      'GROUP',
      'HAVING',
      'ORDER',
      'LIMIT',
      'OFFSET',
      'ASC',
      'DESC',
    ].includes(t.value.toUpperCase());
  }

  private parseExpr(): Expr {
    return this.parseOr();
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.matchKeyword('OR')) {
      left = { kind: 'binary', op: 'OR', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseNot();
    while (this.matchKeyword('AND')) {
      left = { kind: 'binary', op: 'AND', left, right: this.parseNot() };
    }
    return left;
  }

  private parseNot(): Expr {
    if (this.matchKeyword('NOT')) {
      return { kind: 'unary', op: 'NOT', expr: this.parseNot() };
    }
    return this.parseComparison();
  }

  private parseComparison(): Expr {
    const left = this.parseAdditive();

    // IS [NOT] NULL
    if (this.matchKeyword('IS')) {
      const negated = this.matchKeyword('NOT');
      this.expectKeyword('NULL');
      return { kind: 'isNull', expr: left, negated };
    }

    // [NOT] BETWEEN / IN / LIKE / ILIKE
    let negated = false;
    if (
      this.isKeyword('NOT') &&
      (this.isKeyword('BETWEEN', 1) ||
        this.isKeyword('IN', 1) ||
        this.isKeyword('LIKE', 1) ||
        this.isKeyword('ILIKE', 1))
    ) {
      this.next();
      negated = true;
    }

    if (this.matchKeyword('BETWEEN')) {
      const low = this.parseAdditive();
      this.expectKeyword('AND');
      const high = this.parseAdditive();
      return { kind: 'between', expr: left, low, high, negated };
    }

    if (this.matchKeyword('IN')) {
      this.expect('LPAREN', '(');
      const list: Expr[] = [];
      do {
        list.push(this.parseExpr());
      } while (this.peek().type === 'COMMA' && this.next());
      this.expect('RPAREN', ')');
      return { kind: 'in', expr: left, list, negated };
    }

    if (this.matchKeyword('LIKE')) {
      return { kind: 'like', expr: left, pattern: this.parseAdditive(), negated, insensitive: false };
    }
    if (this.matchKeyword('ILIKE')) {
      return { kind: 'like', expr: left, pattern: this.parseAdditive(), negated, insensitive: true };
    }

    const opTok = this.peek();
    if (opTok.type === 'OP' && ['=', '!=', '<', '<=', '>', '>='].includes(opTok.value)) {
      this.next();
      return { kind: 'binary', op: opTok.value, left, right: this.parseAdditive() };
    }

    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (this.peek().type === 'OP' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    while (
      this.peek().type === 'STAR' ||
      (this.peek().type === 'OP' && (this.peek().value === '/' || this.peek().value === '%'))
    ) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.peek().type === 'OP' && this.peek().value === '-') {
      this.next();
      return { kind: 'unary', op: '-', expr: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    const t = this.peek();

    if (t.type === 'LPAREN') {
      this.next();
      const expr = this.parseExpr();
      this.expect('RPAREN', ')');
      return expr;
    }

    if (t.type === 'NUMBER') {
      this.next();
      return { kind: 'literal', value: Number(t.value) };
    }

    if (t.type === 'STRING') {
      this.next();
      return { kind: 'literal', value: t.value };
    }

    if (t.type === 'IDENT') {
      const upper = t.value.toUpperCase();
      if (!t.quoted && upper === 'NULL') {
        this.next();
        return { kind: 'literal', value: null };
      }
      if (!t.quoted && upper === 'TRUE') {
        this.next();
        return { kind: 'literal', value: true };
      }
      if (!t.quoted && upper === 'FALSE') {
        this.next();
        return { kind: 'literal', value: false };
      }

      // Aggregate function call
      if (!t.quoted && AGG_NAMES.has(upper) && this.peek(1).type === 'LPAREN') {
        const fn = upper as AggFn;
        this.next();
        this.next(); // '('
        let distinct = false;
        let arg: Expr | '*';
        if (this.peek().type === 'STAR') {
          if (fn !== 'COUNT') {
            throw new Error(`${fn}(*) is not supported; pass a column name.`);
          }
          this.next();
          arg = '*';
        } else {
          distinct = this.matchKeyword('DISTINCT');
          arg = this.parseExpr();
        }
        this.expect('RPAREN', ')');
        const labelArg = arg === '*' ? '*' : exprLabel(arg);
        const raw = `${fn}(${distinct ? 'DISTINCT ' : ''}${labelArg})`;
        return { kind: 'agg', fn, arg, distinct, raw };
      }

      this.next();
      return { kind: 'ident', name: t.value };
    }

    throw new Error(`Unexpected token "${t.value || 'end of query'}" at position ${t.pos}.`);
  }
}

function exprLabel(expr: Expr): string {
  switch (expr.kind) {
    case 'ident':
      return expr.name;
    case 'literal':
      return expr.value === null ? 'NULL' : String(expr.value);
    case 'agg':
      return expr.raw;
    case 'binary':
      return `${exprLabel(expr.left)} ${expr.op} ${exprLabel(expr.right)}`;
    case 'unary':
      return expr.op === '-' ? `-${exprLabel(expr.expr)}` : `NOT ${exprLabel(expr.expr)}`;
    default:
      return 'expr';
  }
}

function containsAgg(expr: Expr): boolean {
  switch (expr.kind) {
    case 'agg':
      return true;
    case 'unary':
      return containsAgg(expr.expr);
    case 'binary':
      return containsAgg(expr.left) || containsAgg(expr.right);
    case 'isNull':
      return containsAgg(expr.expr);
    case 'between':
      return containsAgg(expr.expr) || containsAgg(expr.low) || containsAgg(expr.high);
    case 'in':
      return containsAgg(expr.expr) || expr.list.some(containsAgg);
    case 'like':
      return containsAgg(expr.expr) || containsAgg(expr.pattern);
    default:
      return false;
  }
}

function toNumeric(val: CellValue): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'bigint') return Number(val);
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val instanceof Date) return val.getTime();
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function compareSqlValues(a: CellValue, b: CellValue): number {
  const aNull = isNullish(a);
  const bNull = isNullish(b);
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;

  if (typeof a === 'bigint' && typeof b === 'bigint') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const na = toNumeric(a);
  const nb = toNumeric(b);
  if (na !== null && nb !== null && typeof a !== 'string' && typeof b !== 'string') {
    return na - nb;
  }
  if (a instanceof Date || b instanceof Date) {
    const ta = a instanceof Date ? a.getTime() : Date.parse(String(a));
    const tb = b instanceof Date ? b.getTime() : Date.parse(String(b));
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
  }
  return formatCellValue(a).localeCompare(formatCellValue(b), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function likeToRegex(pattern: string, insensitive: boolean): RegExp {
  let regex = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '%') regex += '.*';
    else if (ch === '_') regex += '.';
    else regex += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  regex += '$';
  return new RegExp(regex, insensitive ? 'is' : 's');
}

function inferLogicalType(values: CellValue[]): LogicalColumnType {
  let nonNull = 0;
  let ints = 0;
  let floats = 0;
  let bools = 0;
  let dates = 0;
  for (let i = 0; i < Math.min(values.length, 200); i++) {
    const v = values[i];
    if (v === null || v === undefined) continue;
    nonNull++;
    if (typeof v === 'boolean') bools++;
    else if (typeof v === 'bigint') ints++;
    else if (typeof v === 'number') {
      if (Number.isInteger(v)) ints++;
      else floats++;
    } else if (v instanceof Date) dates++;
  }
  if (nonNull === 0) return 'UTF8';
  if (bools === nonNull) return 'BOOLEAN';
  if (ints === nonNull) return 'INT64';
  if (ints + floats === nonNull) return 'FLOAT64';
  if (dates === nonNull) return 'TIMESTAMP';
  return 'UTF8';
}

export function executeSql(
  sql: string,
  rows: TableRow[],
  columns: ColumnSchema[],
): SqlResult {
  const trimmed = sql.trim();
  if (!trimmed) {
    throw new Error('Enter a SQL SELECT query.');
  }

  const startedAt = performance.now();
  const tokens = tokenize(trimmed);
  const ast = new Parser(tokens).parseSelect();

  const colMap = new Map<string, string>();
  for (const c of columns) {
    colMap.set(c.name.toLowerCase(), c.name);
  }
  const availableCols = columns.map((c) => c.name).join(', ');

  const resolveColumn = (name: string): string => {
    const exact = columns.find((c) => c.name === name);
    if (exact) return exact.name;
    const ci = colMap.get(name.toLowerCase());
    if (ci) return ci;
    throw new Error(`Unknown column "${name}". Available columns: ${availableCols}`);
  };

  const evalExpr = (
    expr: Expr,
    row: TableRow,
    groupRows?: TableRow[],
    aliasScope?: Map<string, CellValue>,
  ): CellValue => {
    switch (expr.kind) {
      case 'literal':
        return expr.value;
      case 'ident': {
        if (aliasScope?.has(expr.name.toLowerCase())) {
          return aliasScope.get(expr.name.toLowerCase()) ?? null;
        }
        const resolved = resolveColumn(expr.name);
        return row[resolved] ?? null;
      }
      case 'unary': {
        if (expr.op === 'NOT') {
          return !Boolean(evalExpr(expr.expr, row, groupRows, aliasScope));
        }
        const n = toNumeric(evalExpr(expr.expr, row, groupRows, aliasScope));
        return n === null ? null : -n;
      }
      case 'isNull': {
        const val = evalExpr(expr.expr, row, groupRows, aliasScope);
        const nullish = isNullish(val);
        return expr.negated ? !nullish : nullish;
      }
      case 'between': {
        const val = evalExpr(expr.expr, row, groupRows, aliasScope);
        if (isNullish(val)) return false;
        const low = evalExpr(expr.low, row, groupRows, aliasScope);
        const high = evalExpr(expr.high, row, groupRows, aliasScope);
        const ok = compareSqlValues(val, low) >= 0 && compareSqlValues(val, high) <= 0;
        return expr.negated ? !ok : ok;
      }
      case 'in': {
        const val = evalExpr(expr.expr, row, groupRows, aliasScope);
        if (isNullish(val)) return false;
        const matched = expr.list.some(
          (item) => compareSqlValues(val, evalExpr(item, row, groupRows, aliasScope)) === 0,
        );
        return expr.negated ? !matched : matched;
      }
      case 'like': {
        const val = evalExpr(expr.expr, row, groupRows, aliasScope);
        if (isNullish(val)) return false;
        const pat = evalExpr(expr.pattern, row, groupRows, aliasScope);
        const matched = likeToRegex(String(pat ?? ''), expr.insensitive).test(formatCellValue(val));
        return expr.negated ? !matched : matched;
      }
      case 'binary': {
        if (expr.op === 'AND') {
          return (
            Boolean(evalExpr(expr.left, row, groupRows, aliasScope)) &&
            Boolean(evalExpr(expr.right, row, groupRows, aliasScope))
          );
        }
        if (expr.op === 'OR') {
          return (
            Boolean(evalExpr(expr.left, row, groupRows, aliasScope)) ||
            Boolean(evalExpr(expr.right, row, groupRows, aliasScope))
          );
        }
        const lv = evalExpr(expr.left, row, groupRows, aliasScope);
        const rv = evalExpr(expr.right, row, groupRows, aliasScope);
        if ('+-*/%'.includes(expr.op)) {
          const ln = toNumeric(lv);
          const rn = toNumeric(rv);
          if (ln === null || rn === null) return null;
          if (expr.op === '+') return ln + rn;
          if (expr.op === '-') return ln - rn;
          if (expr.op === '*') return ln * rn;
          if (expr.op === '/') return rn === 0 ? null : ln / rn;
          return rn === 0 ? null : ln % rn;
        }
        if (isNullish(lv) || isNullish(rv)) {
          return false;
        }
        const cmp = compareSqlValues(lv, rv);
        switch (expr.op) {
          case '=':
            return cmp === 0;
          case '!=':
            return cmp !== 0;
          case '<':
            return cmp < 0;
          case '<=':
            return cmp <= 0;
          case '>':
            return cmp > 0;
          case '>=':
            return cmp >= 0;
          default:
            return false;
        }
      }
      case 'agg': {
        const targetRows = groupRows ?? [row];
        if (expr.arg === '*') {
          return targetRows.length;
        }
        const vals: CellValue[] = [];
        const seen = expr.distinct ? new Set<string>() : null;
        for (const r of targetRows) {
          const v = evalExpr(expr.arg, r);
          if (isNullish(v)) continue;
          if (seen) {
            const key = formatCellValue(v);
            if (seen.has(key)) continue;
            seen.add(key);
          }
          vals.push(v);
        }
        if (expr.fn === 'COUNT') return vals.length;
        if (vals.length === 0) return null;
        if (expr.fn === 'SUM' || expr.fn === 'AVG') {
          let sum = 0;
          let count = 0;
          for (const v of vals) {
            const n = toNumeric(v);
            if (n !== null) {
              sum += n;
              count++;
            }
          }
          if (count === 0) return null;
          return expr.fn === 'SUM' ? sum : sum / count;
        }
        let best = vals[0];
        for (let i = 1; i < vals.length; i++) {
          const cmp = compareSqlValues(vals[i], best);
          if ((expr.fn === 'MIN' && cmp < 0) || (expr.fn === 'MAX' && cmp > 0)) {
            best = vals[i];
          }
        }
        return best;
      }
    }
  };

  // 1. WHERE filter
  const filteredRows = ast.where
    ? rows.filter((r) => Boolean(evalExpr(ast.where!, r)))
    : rows;

  // 2. Determine whether query uses aggregation / GROUP BY
  const hasSelectAgg = ast.items.some((item) => item.expr && containsAgg(item.expr));
  const isGrouped = ast.groupBy.length > 0 || hasSelectAgg || Boolean(ast.having);

  // 3. Build output column descriptors
  const outCols: Array<{ name: string; expr?: Expr; sourceCol?: string }> = [];
  for (const item of ast.items) {
    if (item.star) {
      for (const col of columns) {
        outCols.push({ name: col.name, sourceCol: col.name });
      }
    } else if (item.expr) {
      outCols.push({
        name: item.alias ?? exprLabel(item.expr),
        expr: item.expr,
      });
    }
  }

  interface WorkingRow {
    values: CellValue[];
    aliasScope: Map<string, CellValue>;
    sourceRow: TableRow;
    groupRows?: TableRow[];
  }

  let working: WorkingRow[];

  if (isGrouped) {
    const groups = new Map<string, TableRow[]>();
    if (ast.groupBy.length === 0) {
      groups.set('__ALL__', filteredRows);
    } else {
      for (const r of filteredRows) {
        const key = ast.groupBy
          .map((g) => {
            const v = evalExpr(g, r);
            return isNullish(v) ? '\0NULL' : `${typeof v}:${formatCellValue(v)}`;
          })
          .join('\x1f');
        let bucket = groups.get(key);
        if (!bucket) {
          bucket = [];
          groups.set(key, bucket);
        }
        bucket.push(r);
      }
    }

    working = [];
    for (const bucket of groups.values()) {
      const repRow = bucket[0] ?? {};
      const aliasScope = new Map<string, CellValue>();
      const values = outCols.map((col) => {
        const val = col.sourceCol
          ? repRow[col.sourceCol] ?? null
          : evalExpr(col.expr!, repRow, bucket, aliasScope);
        aliasScope.set(col.name.toLowerCase(), val);
        return val;
      });
      if (ast.having && !Boolean(evalExpr(ast.having, repRow, bucket, aliasScope))) {
        continue;
      }
      working.push({ values, aliasScope, sourceRow: repRow, groupRows: bucket });
    }
  } else {
    working = filteredRows.map((r) => {
      const aliasScope = new Map<string, CellValue>();
      const values = outCols.map((col) => {
        const val = col.sourceCol ? r[col.sourceCol] ?? null : evalExpr(col.expr!, r, undefined, aliasScope);
        aliasScope.set(col.name.toLowerCase(), val);
        return val;
      });
      return { values, aliasScope, sourceRow: r };
    });
  }

  // 4. DISTINCT
  if (ast.distinct) {
    const seen = new Set<string>();
    working = working.filter((w) => {
      const key = w.values.map((v) => (isNullish(v) ? '\0NULL' : formatCellValue(v))).join('\x1f');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // 5. ORDER BY
  if (ast.orderBy.length > 0) {
    working.sort((a, b) => {
      for (const order of ast.orderBy) {
        const va = evalExpr(order.expr, a.sourceRow, a.groupRows, a.aliasScope);
        const vb = evalExpr(order.expr, b.sourceRow, b.groupRows, b.aliasScope);
        const aNull = isNullish(va);
        const bNull = isNullish(vb);
        if (aNull && bNull) continue;
        if (aNull) return 1;
        if (bNull) return -1;
        const cmp = compareSqlValues(va, vb);
        if (cmp !== 0) {
          return order.dir === 'desc' ? -cmp : cmp;
        }
      }
      return 0;
    });
  }

  // 6. LIMIT / OFFSET
  if (ast.offset > 0 || ast.limit !== undefined) {
    const end = ast.limit !== undefined ? ast.offset + ast.limit : undefined;
    working = working.slice(ast.offset, end);
  }

  const schema: ColumnSchema[] = outCols.map((col, idx) => {
    const colVals = working.map((w) => w.values[idx]);
    const type = col.sourceCol
      ? columns.find((c) => c.name === col.sourceCol)?.type ?? inferLogicalType(colVals)
      : inferLogicalType(colVals);
    let nullCount = 0;
    const distinctSet = new Set<string>();
    for (const v of colVals) {
      if (isNullish(v)) nullCount++;
      else if (distinctSet.size < 10000) distinctSet.add(formatCellValue(v, type));
    }
    return {
      name: col.name,
      type,
      nullable: nullCount > 0,
      nullCount,
      distinctCount: distinctSet.size,
    };
  });

  const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;

  return {
    columns: schema,
    rows: working.map((w, idx) => ({
      sourceIndex: idx,
      cells: w.values.map(serializeCellForTransport),
    })),
    rowCount: working.length,
    elapsedMs,
    sql: trimmed,
  };
}

