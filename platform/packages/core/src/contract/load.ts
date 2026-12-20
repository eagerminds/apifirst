import { buildModel } from '../model/build.js';
import type { ApiModel, Finding } from '../model/types.js';
import { digestOf } from '../util/stable.js';
import { bundleContract, canonicalDocument, type BundledContract } from './bundle.js';
import { validateStructure } from './structure.js';

export interface LoadedContract {
  bundle: BundledContract;
  model: ApiModel;
  /** Digest of the canonical bundled document: identifies the contract content. */
  digest: string;
  /** Structural problems and unsupported constructs. */
  findings: Finding[];
}

/**
 * Reads a modular contract from disk: bundle, structural validation and model. No file of the
 * contract may be outside `boundary` (the project directory; by default, that of the root file).
 */
export async function loadContract(rootFile: string, boundary?: string): Promise<LoadedContract> {
  const bundle = bundleContract(rootFile, boundary);
  const structure = await validateStructure(bundle.document);
  const { model, findings } = buildModel(bundle.document);
  return {
    bundle,
    model,
    digest: digestOf(canonicalDocument(bundle.document)),
    findings: [...structure, ...findings],
  };
}

/** Model of an already bundled document (a release baseline). */
export function modelOf(document: Record<string, unknown>): ApiModel {
  return buildModel(document).model;
}
