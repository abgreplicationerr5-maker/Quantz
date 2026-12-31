import { describe, expect, it } from 'vitest';
import { CodebaseIndex, extractImports, extractSymbols, resolveImport, tokenize } from '../codebase';
import { MemoryRuntime } from './helpers';

const FILES: Record<string, string> = {
  '.gitignore': 'ignored-by-git.txt\ndist/\n',
  '.quantzignore': 'ignored-by-quantz.ts\n',
  'src/math.ts': [
    "import { sum } from './util';",
    '',
    'export interface Point { x: number; y: number }',
    '',
    'export type Scalar = number;',
    '',
    'export class Calculator {',
    '  add(a: number, b: number): number {',
    '    return sum(a, b);',
    '  }',
    '  multiply(a: number, b: number): number {',
    '    return a * b;',
    '  }',
    '}',
    '',
    'export function calculateTotal(values: number[]): number {',
    '  return values.reduce((acc, v) => sum(acc, v), 0);',
    '}',
    '',
    'export const MAX_ITEMS = 100;',
    '',
  ].join('\n'),
  'src/util.ts': [
    'export function sum(a: number, b: number): number {',
    '  return a + b;',
    '}',
    '',
    'export const formatter = (value: number) => value.toFixed(2);',
    '',
  ].join('\n'),
  'src/secret/.env': 'OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz\n',
  'src/secret/config.ts': 'export const leaked = "sk-abcdefghijklmnopqrstuvwxyz";\n',
  'ignored-by-git.txt': 'needle in gitignored file\n',
  'ignored-by-quantz.ts': 'export function ignoredSymbol() {}\n',
  'node_modules/lib/index.js': 'export function vendored() {}\n',
  'dist/bundle.js': 'export function bundled() {}\n',
  'src/minified.js': 'var a=1;'.repeat(1200),
  'README.md': '# Quantz Demo\n\nThis sample project demonstrates indexing.\n\n## Usage\n\nRun the calculator.\n',
  'src/python_tool.py': [
    'import os',
    'from .helpers import load',
    '',
    'class Runner:',
    '    def run(self, task):',
    '        return task',
    '',
    'def main():',
    '    return Runner()',
    '',
    'MAX_RETRIES = 3',
    '',
  ].join('\n'),
  'src/helpers.py': 'def load(path):\n    return path\n',
  'src/lib.rs': [
    'use crate::helpers::assemble;',
    '',
    'pub struct Engine {',
    '    pub name: String,',
    '}',
    '',
    'pub trait Runnable {',
    '    fn run(&self);',
    '}',
    '',
    'impl Engine {',
    '    pub fn run(&self) {',
    '        let _ = assemble();',
    '    }',
    '}',
    '',
    'pub fn entry() {',
    '}',
    '',
  ].join('\n'),
  'src/helpers.rs': 'pub fn assemble() {}\n',
  'src/main.go': [
    'package main',
    '',
    'import "fmt"',
    '',
    'type Server struct {',
    '\tPort int',
    '}',
    '',
    'func (s *Server) Start() {',
    '\tfmt.Println(s.Port)',
    '}',
    '',
    'func main() {',
    '}',
    '',
  ].join('\n'),
};

async function buildFixture() {
  const runtime = new MemoryRuntime(FILES);
  const index = new CodebaseIndex({ chunkLines: 10, chunkOverlap: 3 });
  const stats = await index.build(runtime.fileProvider());
  return { runtime, index, stats };
}

describe('tokenize', () => {
  it('splits camelCase and snake_case and drops stopwords', () => {
    const tokens = tokenize('calculateTotalValue get_user_name const the of');
    expect(tokens).toEqual(expect.arrayContaining(['calculatetotalvalue', 'calculate', 'total', 'value', 'get_user_name', 'get', 'user', 'name']));
    expect(tokens).not.toContain('const');
    expect(tokens).not.toContain('the');
    expect(tokens).not.toContain('of');
  });
});

describe('CodebaseIndex.build', () => {
  it('indexes workspace files and excludes ignored, vendored, generated and secret files', async () => {
    const { index, stats } = await buildFixture();
    const files = index.listFiles();
    expect(files).toEqual(expect.arrayContaining(['src/math.ts', 'src/util.ts', 'README.md', 'src/python_tool.py', 'src/helpers.py', 'src/lib.rs', 'src/helpers.rs', 'src/main.go', '.gitignore', '.quantzignore']));
    expect(files).not.toContain('ignored-by-git.txt');
    expect(files).not.toContain('ignored-by-quantz.ts');
    expect(files).not.toContain('node_modules/lib/index.js');
    expect(files).not.toContain('dist/bundle.js');
    expect(files).not.toContain('src/minified.js');
    expect(files).not.toContain('src/secret/.env');
    expect(files).not.toContain('src/secret/config.ts');
    // README mentions the token 'needle'? No - gitignored file must not leak into search.
    expect(index.search('needle').hits).toHaveLength(0);
    expect(stats.files).toBe(files.length);
    expect(stats.chunks).toBeGreaterThan(files.length);
    expect(stats.symbols).toBeGreaterThan(15);
    expect(stats.languages.typescript).toBe(2); // src/secret/config.ts is excluded with its directory
    expect(stats.skipped.secret).toBe(2); // src/secret/.env and src/secret/config.ts
    expect(stats.skipped.generated).toBeGreaterThanOrEqual(1);
    expect(index.search('leaked').hits).toHaveLength(0);
  });

  it('never indexes .env style secrets even when the content holds credentials', async () => {
    const runtime = new MemoryRuntime({ 'config/.env.local': 'TOKEN=abc', 'keys/id_rsa': 'PRIVATE', 'src/ok.ts': 'export const ok = 1;' });
    const index = new CodebaseIndex();
    const stats = await index.build(runtime.fileProvider());
    expect(index.listFiles()).toEqual(['src/ok.ts']);
    expect(stats.skipped.secret).toBe(2);
  });
});

describe('symbol extraction', () => {
  it('extracts TypeScript symbols with containers and kinds', async () => {
    const { index } = await buildFixture();
    const syms = index.symbols('src/math.ts');
    const byName = Object.fromEntries(syms.map((s) => [`${s.container ? `${s.container}.` : ''}${s.name}`, s]));
    expect(byName['Point']).toMatchObject({ kind: 'interface', line: 3 });
    expect(byName['Scalar']).toMatchObject({ kind: 'type', line: 5 });
    expect(byName['Calculator']).toMatchObject({ kind: 'class', line: 7 });
    expect(byName['Calculator.add']).toMatchObject({ kind: 'method', line: 8, container: 'Calculator' });
    expect(byName['Calculator.multiply']).toMatchObject({ kind: 'method', line: 11 });
    expect(byName['calculateTotal']).toMatchObject({ kind: 'function', line: 16 });
    expect(byName['MAX_ITEMS']).toMatchObject({ kind: 'constant', line: 20 });
  });

  it('extracts Python symbols, methods and constants', async () => {
    const { index } = await buildFixture();
    const syms = index.symbols('src/python_tool.py');
    expect(syms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Runner', kind: 'class' }),
        expect.objectContaining({ name: 'run', kind: 'method', container: 'Runner' }),
        expect.objectContaining({ name: 'main', kind: 'function' }),
        expect.objectContaining({ name: 'MAX_RETRIES', kind: 'constant' }),
      ]),
    );
    const main = syms.find((s) => s.name === 'main')!;
    expect(main.container).toBeUndefined();
  });

  it('extracts Rust, Go and Markdown symbols', async () => {
    const { index } = await buildFixture();
    const rust = index.symbols('src/lib.rs');
    expect(rust).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Engine', kind: 'struct' }),
        expect.objectContaining({ name: 'Runnable', kind: 'trait' }),
        expect.objectContaining({ name: 'Engine', kind: 'impl' }),
        expect.objectContaining({ name: 'run', kind: 'method', container: 'Engine' }),
        expect.objectContaining({ name: 'entry', kind: 'function' }),
      ]),
    );
    const go = index.symbols('src/main.go');
    expect(go).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Server', kind: 'struct' }),
        expect.objectContaining({ name: 'Start', kind: 'method', container: 'Server' }),
        expect.objectContaining({ name: 'main', kind: 'function' }),
      ]),
    );
    const md = index.symbols('README.md');
    expect(md.map((s) => s.name)).toEqual(['Quantz Demo', 'Usage']);
  });

  it('extracts C, C++, C# and Java-like symbols heuristically', () => {
    const c = extractSymbols('src/main.c', ['#include <stdio.h>', 'struct Point {', '  int x;', '};', 'int add(int a, int b) {', '  return a + b;', '}', ''].join('\n'));
    expect(c).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Point', kind: 'struct' }), expect.objectContaining({ name: 'add', kind: 'function' })]));
    const cpp = extractSymbols('src/app.cpp', ['#include "point.h"', 'class Widget {', 'public:', '  void draw() {', '  }', '};', ''].join('\n'));
    expect(cpp).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Widget', kind: 'class' }), expect.objectContaining({ name: 'draw', kind: 'method', container: 'Widget' })]));
    const cs = extractSymbols('src/App.cs', ['using System;', 'namespace Demo {', '  public class Service {', '    public async Task<int> RunAsync(string name) {', '      return 1;', '    }', '  }', '}', ''].join('\n'));
    expect(cs).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Service', kind: 'class' }), expect.objectContaining({ name: 'RunAsync', kind: 'method', container: 'Service' })]));
    const java = extractSymbols('src/App.java', ['package demo;', 'import java.util.List;', 'public class App {', '  public static void main(String[] args) {', '  }', '}', ''].join('\n'));
    expect(java).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'App', kind: 'class' }), expect.objectContaining({ name: 'main', kind: 'method', container: 'App' })]));
  });
});

describe('imports and dependency graph', () => {
  it('extracts and resolves relative imports per language', async () => {
    const { index } = await buildFixture();
    const math = index.getFile('src/math.ts')!;
    expect(math.imports[0]).toMatchObject({ specifier: './util', resolved: 'src/util.ts', line: 1 });
    const py = index.getFile('src/python_tool.py')!;
    expect(py.imports).toEqual(expect.arrayContaining([expect.objectContaining({ specifier: 'os' }), expect.objectContaining({ specifier: '.helpers', resolved: 'src/helpers.py' })]));
    const graph = index.dependencyGraph();
    expect(graph.edges).toEqual(
      expect.arrayContaining([
        { from: 'src/math.ts', to: 'src/util.ts' },
        { from: 'src/python_tool.py', to: 'src/helpers.py' },
        { from: 'src/lib.rs', to: 'src/helpers.rs' },
      ]),
    );
    expect(graph.external).toEqual(expect.arrayContaining([{ from: 'src/main.go', specifier: 'fmt' }, { from: 'src/python_tool.py', specifier: 'os' }]));
    expect(index.importersOf('src/util.ts')).toEqual(['src/math.ts']);
  });

  it('handles TS re-exports, require and dynamic import', () => {
    const refs = extractImports('a.ts', "import x from './x';\nexport * from './y';\nconst z = require('./z');\nconst d = import('./d');\n", 'typescript');
    expect(refs.map((r) => r.specifier).sort()).toEqual(['./d', './x', './y', './z']);
    const set = new Set(['a.ts', 'x.ts', 'y/index.ts', 'z.js', 'd.tsx']);
    expect(resolveImport('a.ts', './y', 'typescript', set)).toBe('y/index.ts');
    expect(resolveImport('a.ts', './d', 'typescript', set)).toBe('d.tsx');
    expect(resolveImport('a.ts', 'react', 'typescript', set)).toBeUndefined();
  });
});

describe('search', () => {
  it('finds full-text matches with include and regex filters', async () => {
    const { index } = await buildFixture();
    const plain = index.search('calculateTotal');
    expect(plain.hits[0]).toMatchObject({ path: 'src/math.ts', line: 16 });
    expect(plain.hits[0].text).toContain('export function calculateTotal');
    const limited = index.search('sum', { include: 'src/*.ts', maxResults: 2 });
    expect(limited.hits).toHaveLength(2);
    expect(limited.truncated).toBe(true);
    expect(limited.hits.every((h) => h.path.startsWith('src/'))).toBe(true);
    const regex = index.search('function\\s+\\w+\\(', { regex: true, maxResults: 100 });
    expect(regex.hits.map((h) => h.path)).toEqual(expect.arrayContaining(['src/math.ts', 'src/util.ts']));
    expect(regex.hits.some((h) => h.path === 'src/helpers.py')).toBe(false);
    const caseInsensitive = index.search('calculator', { caseSensitive: false });
    expect(caseInsensitive.hits.length).toBeGreaterThan(0);
    expect(index.search('Calculator').hits.length).toBeGreaterThan(0);
    expect(() => index.search('([', { regex: true })).toThrowError(/Invalid regular expression/);
  });

  it('finds symbols and references', async () => {
    const { index } = await buildFixture();
    const syms = index.searchSymbols('calc');
    expect(syms[0]).toMatchObject({ name: 'Calculator', kind: 'class', path: 'src/math.ts' });
    expect(syms.map((s) => s.name)).toEqual(expect.arrayContaining(['calculateTotal', 'Calculator']));
    const refs = index.references('sum');
    const utilRef = refs.find((r) => r.path === 'src/util.ts' && r.line === 1);
    expect(utilRef?.isDefinition).toBe(true);
    expect(refs.filter((r) => r.path === 'src/math.ts').length).toBeGreaterThanOrEqual(3);
    expect(refs.find((r) => r.path === 'src/math.ts' && r.line === 9)?.isDefinition).toBe(false);
    expect(index.references('')).toEqual([]);
  });

  it('ranks semantically similar code first', async () => {
    const { index } = await buildFixture();
    const hits = index.semanticSearch('calculator add two numbers', 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].path).toBe('src/math.ts');
    expect(hits[0].score).toBeGreaterThan(0);
    expect(hits[0].preview.length).toBeGreaterThan(0);
    const pyHits = index.semanticSearch('runner task retries', 5);
    expect(pyHits[0].path).toBe('src/python_tool.py');
    expect(index.semanticSearch('   ', 5)).toEqual([]);
  });

  it('selects relevant files within a token budget, including dependencies', async () => {
    const { index } = await buildFixture();
    const ctx = index.relevantFiles('calculator', 2000);
    const paths = ctx.files.map((f) => f.path);
    expect(paths[0]).toBe('src/math.ts');
    expect(paths).toContain('src/util.ts');
    // An exact symbol match outranks semantic similarity and pulls in its dependency.
    expect(ctx.files.find((f) => f.path === 'src/math.ts')?.reason).toBe('symbol');
    expect(ctx.files.find((f) => f.path === 'src/util.ts')?.reason).toBe('dependency');
    expect(ctx.totalTokens).toBeLessThanOrEqual(2000);
    const semanticOnly = index.relevantFiles('add two numbers together', 2000);
    expect(semanticOnly.files[0].path).toBe('src/math.ts');
    expect(semanticOnly.files[0].reason).toBe('semantic');
    expect(semanticOnly.files.map((f) => f.path)).toContain('src/util.ts');
    const tight = index.relevantFiles('calculator', 120);
    expect(tight.totalTokens).toBeLessThanOrEqual(120);
    expect(tight.truncated).toBe(true);
    expect(tight.files.length).toBeLessThanOrEqual(1);
    const sym = index.relevantFiles('MAX_RETRIES', 500);
    expect(sym.files.map((f) => f.path)).toContain('src/python_tool.py');
  });
});

describe('incremental updates', () => {
  it('updates, removes and adds files without rebuilding', async () => {
    const { index } = await buildFixture();
    const before = index.stats();
    index.updateFile('src/util.ts', 'export function sum(a: number, b: number): number {\n  return a + b + 0;\n}\n\nexport function product(a: number, b: number): number {\n  return a * b;\n}\n');
    expect(index.stats().files).toBe(before.files);
    expect(index.searchSymbols('product')[0]).toMatchObject({ path: 'src/util.ts', kind: 'function' });
    expect(index.search('product').hits[0].path).toBe('src/util.ts');
    expect(index.dependencyGraph().edges).toEqual(expect.arrayContaining([{ from: 'src/math.ts', to: 'src/util.ts' }]));

    index.removeFile('src/util.ts');
    expect(index.stats().files).toBe(before.files - 1);
    expect(index.search('product').hits).toHaveLength(0);
    expect(index.dependencyGraph().edges.some((e) => e.to === 'src/util.ts')).toBe(false);
    expect(index.has('src/util.ts')).toBe(false);

    index.updateFile('src/extra.ts', 'export function brandNewHelper() {\n  return 42;\n}\n');
    expect(index.searchSymbols('brandNewHelper')[0]).toMatchObject({ kind: 'function', path: 'src/extra.ts' });
    expect(index.stats().files).toBe(before.files);

    // Updating a file to secret-like or ignored paths removes it and refuses re-adding.
    index.updateFile('src/extra.ts', null);
    expect(index.updateFile('config/.env', 'SECRET=1')).toBe(false);
    expect(index.has('config/.env')).toBe(false);
  });

  it('reports stats with languages and edges', async () => {
    const { index } = await buildFixture();
    const stats = index.stats();
    expect(stats.languages).toMatchObject({ typescript: expect.any(Number), python: 2, rust: 2, go: 1, markdown: 1 });
    expect(stats.edges).toBeGreaterThanOrEqual(3);
    expect(stats.externalImports).toBeGreaterThanOrEqual(2);
    expect(stats.builtAt).toBeGreaterThan(0);
  });
});
