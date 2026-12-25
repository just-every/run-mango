import {test} from '@playwright/test';
import {walk0 as section0} from "./held.flow";
import {walk1 as section1} from "./held.flow";
import {walk0 as section2} from "./hostile.flow";
import {agentImport} from "./agent-import.flow";
import {oldTools} from "./old-tools.flow";
import {cameBack} from "./came-back.flow";

test("[CONT-002][CONT-004][CONT-006][CONT-010][CONT-038] restrictive move-in states win across held imports, retry, undo, rejected archives and an import an agent makes", async ({page}, info) => {
  test.setTimeout(900000);
  await section0({page} as any, info);
  await section1({page} as any, info);
  await section2({page} as any, info);
  await agentImport(page);
  await oldTools();
  await cameBack(page);
});
