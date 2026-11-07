import { STTAdapter, STTResult } from './types';

export class MockSTTAdapter implements STTAdapter {
  public readonly name: string = 'mock';

  private scriptedTranscripts: Array<{ text: string; language_code?: string }> = [];
  private index: number = 0;
  private customHandler?: (wavBuffer: Buffer) => Promise<STTResult> | STTResult;

  public setScriptedTranscripts(transcripts: Array<string | { text: string; language_code?: string }>): void {
    this.scriptedTranscripts = transcripts.map((t) =>
      typeof t === 'string' ? { text: t } : t
    );
    this.index = 0;
  }

  public setCustomHandler(handler: (wavBuffer: Buffer) => Promise<STTResult> | STTResult): void {
    this.customHandler = handler;
  }

  public clear(): void {
    this.scriptedTranscripts = [];
    this.index = 0;
    this.customHandler = undefined;
  }

  public async transcribe(
    wavBuffer: Buffer,
    _mode = 'codemix',
    _languageHint?: string
  ): Promise<STTResult> {
    const t0 = Date.now();

    if (this.customHandler) {
      const res = await this.customHandler(wavBuffer);
      return {
        ...res,
        duration_ms: Date.now() - t0
      };
    }

    if (this.index < this.scriptedTranscripts.length) {
      const item = this.scriptedTranscripts[this.index++];
      return {
        text: item.text,
        language_code: item.language_code || 'te-IN',
        duration_ms: Date.now() - t0
      };
    }

    // Default fallback
    return {
      text: 'ఒక కిలో కందిపప్పు వేయండి',
      language_code: 'te-IN',
      duration_ms: Date.now() - t0
    };
  }
}
