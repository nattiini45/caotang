/**
 * The inspector's per-node sections: export style, codex attachments and mentions, scene declarations (with its thread and
 * knowledge editors), a folder's story part, and publishing — all in the Story details area of the inspector
 * (../Inspector.tsx; modern-interface.md). Each section lives in its own module under inspector/:
 * scene-style-section.tsx, codex-section.tsx, scene-meta-section.tsx (with threads-editor.tsx, knowledge-editor.tsx and
 * by-name.ts), story-part.tsx and publish-section.tsx. Every change goes through the command bus.
 */
export { CodexSection } from './inspector/codex-section.js';
export { FolderPartSection } from './inspector/story-part.js';
export { PublishSection } from './inspector/publish-section.js';
export { SceneMetaSection } from './inspector/scene-meta-section.js';
export { SceneStyleSection } from './inspector/scene-style-section.js';
