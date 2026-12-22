import * as vscode from 'vscode';
import {
  auditPrismaSchema,
  AuditFinding,
  AuditResult,
  AuditSeverity,
  RuleConfig,
} from './auditor';

const DIAGNOSTIC_SOURCE = 'Prisma Quick-Audit';

const lastFindingsByUri = new Map<string, AuditFinding[]>();

function isPrismaDocument(document: vscode.TextDocument): boolean {
  return (
    document.languageId === 'prisma' ||
    document.fileName.toLowerCase().endsWith('.prisma')
  );
}

function getAuditSettings(): { enabled: boolean; rules: RuleConfig } {
  const config = vscode.workspace.getConfiguration('prismaQuickAudit');
  return {
    enabled: config.get<boolean>('enable', true),
    rules: {
      PRISMA001: config.get<boolean>('rules.PRISMA001', true),
      PRISMA002: config.get<boolean>('rules.PRISMA002', true),
      PRISMA003: config.get<boolean>('rules.PRISMA003', true),
      PRISMA004: config.get<boolean>('rules.PRISMA004', true),
      PRISMA005: config.get<boolean>('rules.PRISMA005', true),
    },
  };
}

function toVsCodeSeverity(severity: AuditSeverity): vscode.DiagnosticSeverity {
  switch (severity) {
    case 'error':
      return vscode.DiagnosticSeverity.Error;
    case 'warning':
      return vscode.DiagnosticSeverity.Warning;
    case 'info':
      return vscode.DiagnosticSeverity.Information;
  }
}

function toVsCodeRange(finding: AuditFinding): vscode.Range {
  return new vscode.Range(
    new vscode.Position(finding.range.start.line, finding.range.start.character),
    new vscode.Position(finding.range.end.line, finding.range.end.character)
  );
}

function refreshDiagnostics(
  document: vscode.TextDocument,
  collection: vscode.DiagnosticCollection
): AuditResult | null {
  if (!isPrismaDocument(document)) {
    return null;
  }

  const { enabled, rules } = getAuditSettings();
  if (!enabled) {
    collection.delete(document.uri);
    lastFindingsByUri.delete(document.uri.toString());
    return { modelCount: 0, findings: [] };
  }

  const result = auditPrismaSchema(document.getText(), rules);
  lastFindingsByUri.set(document.uri.toString(), result.findings);

  const diagnostics = result.findings.map((finding) => {
    const diagnostic = new vscode.Diagnostic(
      toVsCodeRange(finding),
      finding.message,
      toVsCodeSeverity(finding.severity)
    );
    diagnostic.code = finding.ruleId;
    diagnostic.source = DIAGNOSTIC_SOURCE;
    return diagnostic;
  });

  collection.set(document.uri, diagnostics);
  return result;
}

class PrismaQuickFixProvider implements vscode.CodeActionProvider {
  public static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.QuickFix,
  ];

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    if (!isPrismaDocument(document)) {
      return [];
    }

    const actions: vscode.CodeAction[] = [];
    const findings = lastFindingsByUri.get(document.uri.toString()) ?? [];

    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== DIAGNOSTIC_SOURCE || diagnostic.code !== 'PRISMA001') {
        continue;
      }

      const matchingFinding = findings.find(
        (f) =>
          f.ruleId === 'PRISMA001' &&
          f.quickFixData &&
          f.range.start.line === diagnostic.range.start.line &&
          f.range.start.character === diagnostic.range.start.character
      );

      if (!matchingFinding?.quickFixData) {
        continue;
      }

      const { fieldName, modelEndLine, indent } = matchingFinding.quickFixData;
      const action = new vscode.CodeAction(
        `Add @@index([${fieldName}])`,
        vscode.CodeActionKind.QuickFix
      );
      action.diagnostics = [diagnostic];
      action.isPreferred = true;

      const edit = new vscode.WorkspaceEdit();
      edit.insert(
        document.uri,
        new vscode.Position(modelEndLine, 0),
        `${indent}@@index([${fieldName}])\n`
      );
      action.edit = edit;
      actions.push(action);
    }

    return actions;
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const diagnosticCollection =
    vscode.languages.createDiagnosticCollection('prisma-quick-audit');
  const outputChannel = vscode.window.createOutputChannel('Prisma Quick-Audit');

  context.subscriptions.push(diagnosticCollection, outputChannel);

  // Audit all currently open .prisma documents
  for (const doc of vscode.workspace.textDocuments) {
    refreshDiagnostics(doc, diagnosticCollection);
  }

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      refreshDiagnostics(doc, diagnosticCollection);
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      refreshDiagnostics(doc, diagnosticCollection);
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      diagnosticCollection.delete(doc.uri);
      lastFindingsByUri.delete(doc.uri.toString());
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) {
        refreshDiagnostics(editor.document, diagnosticCollection);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('prismaQuickAudit')) {
        for (const doc of vscode.workspace.textDocuments) {
          refreshDiagnostics(doc, diagnosticCollection);
        }
      }
    })
  );

  // Register Quick Fix provider for both prisma languageId and *.prisma files
  const codeActionProvider = new PrismaQuickFixProvider();
  const providerMetadata: vscode.CodeActionProviderMetadata = {
    providedCodeActionKinds: PrismaQuickFixProvider.providedCodeActionKinds,
  };
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      [{ language: 'prisma' }, { pattern: '**/*.prisma' }],
      codeActionProvider,
      providerMetadata
    )
  );

  // Register "Prisma Audit: Show Summary" command
  context.subscriptions.push(
    vscode.commands.registerCommand('prismaQuickAudit.showSummary', async () => {
      let targetDoc: vscode.TextDocument | undefined =
        vscode.window.activeTextEditor?.document;

      if (!targetDoc || !isPrismaDocument(targetDoc)) {
        const prismaFiles = await vscode.workspace.findFiles(
          '**/*.prisma',
          '**/node_modules/**',
          5
        );
        if (prismaFiles.length === 0) {
          vscode.window.showInformationMessage(
            'Prisma Quick-Audit: No .prisma files found in the workspace.'
          );
          return;
        }
        const preferred =
          prismaFiles.find((uri) => uri.fsPath.endsWith('schema.prisma')) ??
          prismaFiles[0];
        targetDoc = await vscode.workspace.openTextDocument(preferred);
      }

      const { rules } = getAuditSettings();
      const result = auditPrismaSchema(targetDoc.getText(), rules);
      refreshDiagnostics(targetDoc, diagnosticCollection);

      const errorCount = result.findings.filter((f) => f.severity === 'error').length;
      const warningCount = result.findings.filter((f) => f.severity === 'warning').length;
      const infoCount = result.findings.filter((f) => f.severity === 'info').length;

      outputChannel.clear();
      outputChannel.appendLine(`=== Prisma Schema Quick-Audit Summary ===`);
      outputChannel.appendLine(`File: ${targetDoc.fileName}`);
      outputChannel.appendLine(`Models scanned: ${result.modelCount}`);
      outputChannel.appendLine(
        `Findings: ${result.findings.length} total (${errorCount} errors, ${warningCount} warnings, ${infoCount} info)`
      );
      outputChannel.appendLine('');

      for (const f of result.findings) {
        outputChannel.appendLine(
          `[${f.ruleId}] (${f.severity.toUpperCase()}) Line ${f.range.start.line + 1}: ${f.message}`
        );
      }

      outputChannel.show(true);

      vscode.window.showInformationMessage(
        `Prisma Quick-Audit: ${result.modelCount} model(s) scanned — ${result.findings.length} issue(s) (${errorCount} errors, ${warningCount} warnings, ${infoCount} info).`
      );
    })
  );
}

export function deactivate(): void {
  lastFindingsByUri.clear();
}
