import { STTAdapter, STTAdapterOptions, STTResult } from './types';
import { throwIfAborted } from '../../util/abort';

export class MockSTTAdapter implements STTAdapter {
  public readonly name: string = 'mock';

  private scriptedTranscripts: Array<{ text: string; language_code?: string }> = [];
  private index: number = 0;
  private customHandler?: (wavBuffer: Buffer, options?: STTAdapterOptions) => Promise<STTResult> | STTResult;

  public setScriptedTranscripts(transcripts: Array<string | { text: string; language_code?: string }>): void {
    this.scriptedTranscripts = transcripts.map((t) =>
      typeof t === 'string' ? { text: t } : t
    );
    this.index = 0;
  }

  public setCustomHandler(handler: (wavBuffer: Buffer, options?: STTAdapterOptions) => Promise<STTResult> | STTResult): void {
    this.customHandler = handler;
  }

  public clear(): void {
    this.scriptedTranscripts = [];
    this.index = 0;
    this.customHandler = undefined;
  }

  public async transcribe(
    wavBuffer: Buffer,
    options?: STTAdapterOptions
  ): Promise<STTResult> {
    throwIfAborted(options?.signal);
    const t0 = Date.now();

    if (this.customHandler) {
      const res = await this.customHandler(wavBuffer, options);
      throwIfAborted(options?.signal);
      return {
        ...res,
        duration_ms: Date.now() - t0
      };
    }

    if (this.index < this.scriptedTranscripts.length) {
      const item = this.scriptedTranscripts[this.index++];
      return {
        text: item.text,
        language_code: item.language_code || 'en-IN',
        duration_ms: Date.now() - t0
      };
    }

    // Default fallback
    return {
      text: 'Add one kg toor dal',
      language_code: 'en-IN',
      duration_ms: Date.now() - t0
    };
  }
}
