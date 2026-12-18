import type { TargetLaunchSpec } from '@/core/process/execution-target/types';
import {
  type ACPClientConnection,
  type ACPCloseSessionResponse,
  type ACPInitializeResponse,
  type ACPLoadSessionRequest,
  type ACPLoadSessionResponse,
  ACPNativeProcess,
  type ACPNewSessionRequest,
  type ACPNewSessionResponse,
  type ACPPromptRequest,
  type ACPPromptResponse,
  type ACPRequestPermissionRequest,
  type ACPRequestPermissionResponse,
  type ACPResumeSessionRequest,
  type ACPResumeSessionResponse,
  type ACPSessionNotification,
  type ACPSetSessionConfigOptionRequest,
  type ACPSetSessionConfigOptionResponse,
  type ACPSetSessionModelRequest,
  type ACPSetSessionModelResponse,
  type ACPSetSessionModeRequest,
  type ACPSetSessionModeResponse,
} from '@/providers/acp';

export interface ACPNativeConnectionOptions {
  readonly launch: TargetLaunchSpec;
  readonly version: string;
  readonly requestPermission: (request: ACPRequestPermissionRequest) => Promise<ACPRequestPermissionResponse>;
}

export interface ACPNativeConnectionLike {
  readonly launch: TargetLaunchSpec;
  initialize(): Promise<ACPInitializeResponse>;
  newSession(request: ACPNewSessionRequest): Promise<ACPNewSessionResponse>;
  loadSession(request: ACPLoadSessionRequest): Promise<ACPLoadSessionResponse>;
  resumeSession(request: ACPResumeSessionRequest): Promise<ACPResumeSessionResponse>;
  closeSession(sessionId: string): Promise<ACPCloseSessionResponse>;
  setConfigOption(request: ACPSetSessionConfigOptionRequest): Promise<ACPSetSessionConfigOptionResponse>;
  setModel(request: ACPSetSessionModelRequest): Promise<ACPSetSessionModelResponse>;
  setMode(request: ACPSetSessionModeRequest): Promise<ACPSetSessionModeResponse>;
  prompt(request: ACPPromptRequest): Promise<ACPPromptResponse>;
  cancel(sessionId: string): void;
  isAlive(): boolean;
  onClose(listener: (error?: Error) => void): () => void;
  onNotification(listener: (notification: ACPSessionNotification) => void): () => void;
  shutdown(): Promise<void>;
}

export interface ACPNativeConnectionFactory {
  create(options: ACPNativeConnectionOptions): ACPNativeConnectionLike;
}

/** One generic ACP CLI process and its ACP client. */
export class ACPNativeConnection implements ACPNativeConnectionLike {
  readonly launch: TargetLaunchSpec;
  private readonly listeners = new Set<(notification: ACPSessionNotification) => void>();
  private readonly native: ACPNativeProcess;

  constructor(options: ACPNativeConnectionOptions) {
    this.launch = options.launch;
    this.native = new ACPNativeProcess({
      launch: {
        args: options.launch.args,
        command: options.launch.command,
        cwd: options.launch.spawnCwd,
        env: options.launch.env,
        windowsVerbatimArguments: options.launch.windowsVerbatimArguments,
      },
      version: options.version,
      delegate: {
        onSessionNotification: notification => {
          for (const listener of this.listeners) listener(notification);
        },
        requestPermission: options.requestPermission,
      },
    });
  }

  private get client(): ACPClientConnection {
    return this.native.client;
  }

  initialize(): Promise<ACPInitializeResponse> {
    return this.client.initialize();
  }

  newSession(request: ACPNewSessionRequest): Promise<ACPNewSessionResponse> {
    return this.client.newSession(request);
  }

  loadSession(request: ACPLoadSessionRequest): Promise<ACPLoadSessionResponse> {
    return this.client.loadSession(request);
  }

  resumeSession(request: ACPResumeSessionRequest): Promise<ACPResumeSessionResponse> {
    return this.client.resumeSession(request);
  }

  closeSession(sessionId: string): Promise<ACPCloseSessionResponse> {
    return this.client.closeSession({ sessionId });
  }

  setConfigOption(request: ACPSetSessionConfigOptionRequest): Promise<ACPSetSessionConfigOptionResponse> {
    return this.client.setConfigOption(request);
  }

  setModel(request: ACPSetSessionModelRequest): Promise<ACPSetSessionModelResponse> {
    return this.client.setModel(request);
  }

  setMode(request: ACPSetSessionModeRequest): Promise<ACPSetSessionModeResponse> {
    return this.client.setMode(request);
  }

  prompt(request: ACPPromptRequest): Promise<ACPPromptResponse> {
    return this.client.prompt(request);
  }

  cancel(sessionId: string): void {
    this.client.cancel({ sessionId });
  }

  isAlive(): boolean {
    return this.native.isAlive();
  }

  onClose(listener: (error?: Error) => void): () => void {
    return this.native.onClose(listener);
  }

  onNotification(listener: (notification: ACPSessionNotification) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  shutdown(): Promise<void> {
    return this.native.shutdown(() => this.listeners.clear());
  }
}

export const defaultACPNativeConnectionFactory: ACPNativeConnectionFactory = {
  create: options => new ACPNativeConnection(options),
};
