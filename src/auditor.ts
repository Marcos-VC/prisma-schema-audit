export type RuleId = 'PRISMA001' | 'PRISMA002' | 'PRISMA003' | 'PRISMA004' | 'PRISMA005';

export type AuditSeverity = 'error' | 'warning' | 'info';

export interface TextPosition {
  line: number;
  character: number;
}

export interface TextRange {
  start: TextPosition;
  end: TextPosition;
}

export interface AuditFinding {
  ruleId: RuleId;
  severity: AuditSeverity;
  message: string;
  range: TextRange;
  modelName: string;
  /** Present for PRISMA001 to support the "Add @@index([field])" quick fix. */
  quickFixData?: {
    fieldName: string;
    modelEndLine: number;
    indent: string;
  };
}

export interface RuleConfig {
  PRISMA001: boolean;
  PRISMA002: boolean;
  PRISMA003: boolean;
  PRISMA004: boolean;
  PRISMA005: boolean;
}

export const DEFAULT_RULE_CONFIG: RuleConfig = {
  PRISMA001: true,
  PRISMA002: true,
  PRISMA003: true,
  PRISMA004: true,
  PRISMA005: true,
};

export interface AuditResult {
  modelCount: number;
  findings: AuditFinding[];
}

interface ParsedField {
  name: string;
  type: string;
  line: number;
  nameRange: TextRange;
  hasId: boolean;
  hasUnique: boolean;
  hasUpdatedAt: boolean;
  relation?: {
    fields: string[];
    hasOnDelete: boolean;
    range: TextRange;
  };
}

interface ParsedModel {
  name: string;
  headerLine: number;
  nameRange: TextRange;
  endLine: number;
  indent: string;
  fields: ParsedField[];
  hasBlockId: boolean;
  indexedLeadingFields: Set<string>;
  uniqueLeadingFields: Set<string>;
}

const SEARCH_HINT_FIELDS = new Set(['email', 'slug', 'username']);

/**
 * Strips `//` line comments and `/* ... * /` block comments from a single line
 * while tracking multi-line block comment state and respecting string literals.
 */
function stripCommentsFromLine(
  line: string,
  inBlockComment: boolean
): { code: string; inBlockComment: boolean } {
  let code = '';
  let i = 0;
  let inString = false;

  while (i < line.length) {
    if (inBlockComment) {
      if (line[i] === '*' && line[i + 1] === '/') {
        inBlockComment = false;
        code += '  ';
        i += 2;
      } else {
        code += ' ';
        i++;
      }
      continue;
    }

    if (inString) {
      code += line[i];
      if (line[i] === '\\' && i + 1 < line.length) {
        code += line[i + 1];
        i += 2;
        continue;
      }
      if (line[i] === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (line[i] === '"') {
      inString = true;
      code += line[i];
      i++;
      continue;
    }

    if (line[i] === '/' && line[i + 1] === '/') {
      break;
    }

    if (line[i] === '/' && line[i + 1] === '*') {
      inBlockComment = true;
      code += '  ';
      i += 2;
      continue;
    }

    code += line[i];
    i++;
  }

  return { code, inBlockComment };
}

/**
 * Extracts balanced parentheses content starting at `openParenIndex`.
 */
function extractBalancedParens(text: string, openParenIndex: number): { content: string; endIndex: number } | null {
  if (text[openParenIndex] !== '(') {
    return null;
  }
  let depth = 0;
  let inString = false;
  for (let i = openParenIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return {
          content: text.slice(openParenIndex + 1, i),
          endIndex: i + 1,
        };
      }
    }
  }
  return null;
}

/**
 * Parses field names inside `[field1, field2(sort: Desc)]`.
 */
function parseBracketFieldList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim().replace(/\(.*\)$/, '').trim())
    .filter((item) => item.length > 0);
}

/**
 * Parses `model { ... }` blocks from Prisma schema text using a lightweight line scanner.
 */
export function parsePrismaModels(text: string): ParsedModel[] {
  const lines = text.split(/\r?\n/);
  const models: ParsedModel[] = [];

  let inBlockComment = false;
  let currentModel: ParsedModel | null = null;
  let braceDepth = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const stripped = stripCommentsFromLine(rawLine, inBlockComment);
    inBlockComment = stripped.inBlockComment;
    const code = stripped.code;
    const trimmed = code.trim();

    if (!currentModel) {
      const modelMatch = /^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(code);
      if (modelMatch) {
        const modelName = modelMatch[1];
        const nameStart = rawLine.indexOf(modelName, modelMatch[0].indexOf('model') + 5);
        currentModel = {
          name: modelName,
          headerLine: lineIdx,
          nameRange: {
            start: { line: lineIdx, character: nameStart >= 0 ? nameStart : 0 },
            end: { line: lineIdx, character: (nameStart >= 0 ? nameStart : 0) + modelName.length },
          },
          endLine: lineIdx,
          indent: '  ',
          fields: [],
          hasBlockId: false,
          indexedLeadingFields: new Set<string>(),
          uniqueLeadingFields: new Set<string>(),
        };
        braceDepth = 1;
      }
      continue;
    }

    // Track braces inside the model block
    for (const ch of code) {
      if (ch === '{') braceDepth++;
      if (ch === '}') braceDepth--;
    }

    if (braceDepth <= 0) {
      currentModel.endLine = lineIdx;
      models.push(currentModel);
      currentModel = null;
      braceDepth = 0;
      continue;
    }

    if (!trimmed) {
      continue;
    }

    // Capture indentation from first non-empty line inside model
    const indentMatch = /^(\s+)/.exec(rawLine);
    if (indentMatch && currentModel.fields.length === 0) {
      currentModel.indent = indentMatch[1];
    }

    // Block-level attributes (@@id, @@index, @@unique)
    if (trimmed.startsWith('@@')) {
      if (/^@@id\s*\(/.test(trimmed)) {
        currentModel.hasBlockId = true;
        const listMatch = /\[([^\]]+)\]/.exec(trimmed);
        if (listMatch) {
          const idFields = parseBracketFieldList(listMatch[1]);
          if (idFields.length > 0) {
            currentModel.indexedLeadingFields.add(idFields[0]);
          }
        }
      } else if (/^@@index\s*\(/.test(trimmed)) {
        const listMatch = /\[([^\]]+)\]/.exec(trimmed);
        if (listMatch) {
          const idxFields = parseBracketFieldList(listMatch[1]);
          if (idxFields.length > 0) {
            currentModel.indexedLeadingFields.add(idxFields[0]);
          }
        }
      } else if (/^@@unique\s*\(/.test(trimmed)) {
        const listMatch = /\[([^\]]+)\]/.exec(trimmed);
        if (listMatch) {
          const uniqFields = parseBracketFieldList(listMatch[1]);
          if (uniqFields.length > 0) {
            currentModel.uniqueLeadingFields.add(uniqFields[0]);
            currentModel.indexedLeadingFields.add(uniqFields[0]);
          }
        }
      }
      continue;
    }

    // Field line: <name> <type> [attributes...]
    const fieldMatch = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*(?:\[\]|\?)?)(.*)$/.exec(code);
    if (!fieldMatch) {
      continue;
    }

    const fieldName = fieldMatch[1];
    const fieldType = fieldMatch[2];
    const attrs = fieldMatch[3] || '';
    const nameStart = rawLine.indexOf(fieldName);

    const parsedField: ParsedField = {
      name: fieldName,
      type: fieldType,
      line: lineIdx,
      nameRange: {
        start: { line: lineIdx, character: nameStart >= 0 ? nameStart : 0 },
        end: { line: lineIdx, character: (nameStart >= 0 ? nameStart : 0) + fieldName.length },
      },
      hasId: /@id\b/.test(attrs),
      hasUnique: /@unique\b/.test(attrs),
      hasUpdatedAt: /@updatedAt\b/.test(attrs),
    };

    const relMatch = /@relation\s*\(/.exec(code);
    if (relMatch) {
      const openIdx = relMatch.index + relMatch[0].length - 1;
      const balanced = extractBalancedParens(code, openIdx);
      if (balanced) {
        const fieldsArgMatch = /\bfields\s*:\s*\[([^\]]+)\]/.exec(balanced.content);
        const fkFields = fieldsArgMatch ? parseBracketFieldList(fieldsArgMatch[1]) : [];
        const hasOnDelete = /\bonDelete\s*:/.test(balanced.content);

        parsedField.relation = {
          fields: fkFields,
          hasOnDelete,
          range: {
            start: { line: lineIdx, character: relMatch.index },
            end: { line: lineIdx, character: balanced.endIndex },
          },
        };
      }
    }

    currentModel.fields.push(parsedField);
  }

  return models;
}

/**
 * Audits a Prisma schema string and returns model count and rule findings.
 */
export function auditPrismaSchema(
  text: string,
  rules: RuleConfig = DEFAULT_RULE_CONFIG
): AuditResult {
  const models = parsePrismaModels(text);
  const findings: AuditFinding[] = [];

  for (const model of models) {
    const fieldByName = new Map<string, ParsedField>();
    let hasPrimaryKey = model.hasBlockId;
    let hasUpdatedAt = false;

    for (const field of model.fields) {
      fieldByName.set(field.name, field);
      if (field.hasId) {
        hasPrimaryKey = true;
      }
      if (field.hasUpdatedAt) {
        hasUpdatedAt = true;
      }
    }

    // PRISMA003: Missing @id or @@id
    if (rules.PRISMA003 && !hasPrimaryKey) {
      findings.push({
        ruleId: 'PRISMA003',
        severity: 'error',
        message: `Model "${model.name}" does not declare a primary key (@id or @@id).`,
        range: model.nameRange,
        modelName: model.name,
      });
    }

    // PRISMA002: Missing @updatedAt
    if (rules.PRISMA002 && !hasUpdatedAt) {
      findings.push({
        ruleId: 'PRISMA002',
        severity: 'info',
        message: `Model "${model.name}" is missing an @updatedAt timestamp field.`,
        range: model.nameRange,
        modelName: model.name,
      });
    }

    // PRISMA004: Wide Text / Unindexed Unique Search Hint (email, slug, username)
    if (rules.PRISMA004) {
      for (const field of model.fields) {
        if (!SEARCH_HINT_FIELDS.has(field.name.toLowerCase())) {
          continue;
        }
        const isIndexedOrUnique =
          field.hasUnique ||
          field.hasId ||
          model.uniqueLeadingFields.has(field.name) ||
          model.indexedLeadingFields.has(field.name);

        if (!isIndexedOrUnique) {
          findings.push({
            ruleId: 'PRISMA004',
            severity: 'info',
            message: `Field "${field.name}" on model "${model.name}" is commonly used for lookups and has no @unique or @@index.`,
            range: field.nameRange,
            modelName: model.name,
          });
        }
      }
    }

    // PRISMA001 (Missing FK index) & PRISMA005 (Relation without explicit onDelete)
    const reportedMissingIndex = new Set<string>();
    for (const field of model.fields) {
      if (!field.relation) {
        continue;
      }

      if (rules.PRISMA001) {
        for (const fkName of field.relation.fields) {
          if (reportedMissingIndex.has(fkName)) {
            continue;
          }
          const fkField = fieldByName.get(fkName);
          const isCovered =
            (fkField && (fkField.hasId || fkField.hasUnique)) ||
            model.indexedLeadingFields.has(fkName) ||
            model.uniqueLeadingFields.has(fkName);

          if (!isCovered) {
            reportedMissingIndex.add(fkName);
            findings.push({
              ruleId: 'PRISMA001',
              severity: 'warning',
              message: `Foreign key "${fkName}" in model "${model.name}" has no @@index([${fkName}]), @unique, or @id.`,
              range: fkField ? fkField.nameRange : field.relation.range,
              modelName: model.name,
              quickFixData: {
                fieldName: fkName,
                modelEndLine: model.endLine,
                indent: model.indent,
              },
            });
          }
        }
      }

      // Only check onDelete on the owning side of the relation (where fields: [...] is defined)
      if (rules.PRISMA005 && field.relation.fields.length > 0 && !field.relation.hasOnDelete) {
        findings.push({
          ruleId: 'PRISMA005',
          severity: 'warning',
          message: `Relation "${field.name}" in model "${model.name}" does not specify an explicit onDelete action.`,
          range: field.relation.range,
          modelName: model.name,
        });
      }
    }
  }

  return {
    modelCount: models.length,
    findings,
  };
}
