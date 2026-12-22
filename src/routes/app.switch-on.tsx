import {editorLeaf} from '@/core/features/editor/client';
import {createFileRoute} from '@tanstack/react-router';
import {SwitchOnPage} from '@/core/features/switch-on/ui/page';
export const Route=createFileRoute('/app/switch-on')({component:editorLeaf(SwitchOnPage)});
