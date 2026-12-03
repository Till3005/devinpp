import ts from 'typescript';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
if (!configPath) throw new Error('tsconfig.json not found');
const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
const normalizedRoot = root.replace(/\\/g, '/');
const sourceRoot = `${normalizedRoot}/src/`;
const program = ts.createProgram(parsed.fileNames, parsed.options);
const checker = program.getTypeChecker();

function rootSymbol(symbol) {
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
}

const exportsBySymbol = new Map();
for (const sourceFile of program.getSourceFiles()) {
  if (!sourceFile.fileName.replace(/\\/g, '/').startsWith(sourceRoot) || sourceFile.fileName.endsWith('.d.ts')) continue;
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) continue;
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const target = rootSymbol(exported);
    const declaration = (target?.declarations ?? []).find((item) => item.getSourceFile() === sourceFile);
    if (declaration && !exportsBySymbol.has(target)) exportsBySymbol.set(target, { exported, declaration, sourceFile });
  }
}

const references = new Map([...exportsBySymbol.keys()].map((symbol) => [symbol, 0]));
const exportedNames = new Set([...exportsBySymbol.values()].map((entry) => entry.exported.name));
const walk = (node) => {
  if (ts.isIdentifier(node) && exportedNames.has(node.text)) {
    const symbol = rootSymbol(checker.getSymbolAtLocation(node));
    const entry = exportsBySymbol.get(symbol);
    if (entry) {
      const insideDeclaration = node.getSourceFile() === entry.sourceFile && node.getStart() >= entry.declaration.getStart() && node.getEnd() <= entry.declaration.getEnd();
      if (!insideDeclaration) references.set(symbol, references.get(symbol) + 1);
    }
  }
  ts.forEachChild(node, walk);
};
for (const sourceFile of program.getSourceFiles()) {
  if (!sourceFile.fileName.endsWith('.d.ts')) walk(sourceFile);
}

const dead = [];
for (const [symbol, count] of references) {
  if (count !== 0) continue;
  const entry = exportsBySymbol.get(symbol);
  dead.push(`${path.relative(root, entry.sourceFile.fileName)}: ${entry.exported.name}`);
}
if (dead.length) {
  console.error(`dead exported symbols:\n${dead.join('\n')}`);
  process.exit(1);
}
console.log('dead export audit: no zero-reference exported symbols');
