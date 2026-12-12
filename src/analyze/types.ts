export interface PassiveAnalysisConfig {
  enabled?: boolean;
  delayMs?: number;
  includeProcess?: boolean;
  includeAndroid?: boolean;
  /** Read iOS bundle metadata through the Objective-C runtime when it is available. */
  includeIos?: boolean;
  includeNativeModules?: boolean;
  includeThreads?: boolean;
  includeSignals?: boolean;
  nativeModuleScope?: "all" | "app";
  appPackageName?: string | null;
  appNativePaths?: string[];
  maxLogItems?: number;
  maxNativeSignals?: number;
  maxJavaClassSignals?: number;
  maxJavaMethodSignals?: number;
  scanNativeExports?: boolean;
  scanNativeImports?: boolean;
  scanNativeSymbols?: boolean;
  scanJavaClasses?: boolean;
  scanJavaMethods?: boolean;
}

export interface DetectionHooksConfig {
  enabled?: boolean;
  root?: boolean;
  debugger?: boolean;
  ssl?: boolean;
}

export interface ProcessAnalysisInfo {
  pid: number;
  arch: string;
  platform: string;
  pointerSize: number;
  pageSize: number;
  codeSigningPolicy: string;
  debuggerAttached: boolean;
  currentThreadId: number;
  currentDir: string | null;
  homeDir: string | null;
  tmpDir: string | null;
  mainModule: NativeModuleInfo;
}

export interface AndroidAppInfo {
  packageName: string | null;
  label: string | null;
  versionName: string | null;
  versionCode: string | null;
  longVersionCode: string | null;
  processName: string | null;
  sourceDir: string | null;
  publicSourceDir: string | null;
  splitSourceDirs: string[];
  splitPublicSourceDirs: string[];
  nativeLibraryDir: string | null;
  dataDir: string | null;
  targetSdkVersion: number | null;
  minSdkVersion: number | null;
  flags: number | null;
  debuggable: boolean | null;
  sharedLibraryFiles: string[];
  classLoaderCount: number | null;
}

export interface NativeModuleInfo {
  name: string;
  base: string;
  size: number;
  path: string;
}

export interface ThreadEntrypointInfo {
  id: number;
  name: string | null;
  state: string;
  entrypointRoutine: string | null;
  entrypointModule: string | null;
  entrypointParameter: string | null;
}

export type AnalysisSignalCategory =
  | "technology"
  | "ssl-pinning"
  | "root-detection"
  | "debugger"
  | "instrumentation";

export type AnalysisSignalSource =
  | "native-module"
  | "native-export"
  | "native-import"
  | "native-symbol"
  | "java-class"
  | "java-method";

export interface AnalysisSignal {
  category: AnalysisSignalCategory;
  source: AnalysisSignalSource;
  indicator: string;
  name: string;
  moduleName: string | null;
  address: string | null;
}

export interface TechnologyIndicator {
  name: string;
  source: AnalysisSignalSource;
  indicator: string;
  evidence: string;
  moduleName: string | null;
}
