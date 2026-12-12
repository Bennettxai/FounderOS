import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Page, PageBody, PageHeader } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { COPY, localBridge, useLocalOperator } from "@/lib/launch";
import { useThisMac } from "./host";
import { LocalEditor, LocalTerminal } from "./ide";

/**
 * /compute/this-mac (W13-18, master D8): this Mac's own shell (Electron's
 * PTY) and files (the FounderOS home folder), for the install operator in
 * the FounderOS app only. Everywhere else the page says where it opens, and
 * nothing local is reachable: Electron main checks the sender and operator
 * mode on every call.
 */
export function ThisMacScreen() {
  const op = useLocalOperator();
  const shown = useThisMac();
  const bridge = localBridge();
  return (
    <Page data-module="compute">
      <PageHeader
        title="This Mac"
        caption="A terminal and an editor on this Mac, as you, in the FounderOS home folder."
      />
      <PageBody>
        {/* display: contents keeps PageBody's own arrival for whichever state mounts (W03-05). */}
        <div className="contents">
          {op.pending ? (
            <Skeleton shape="input" />
          ) : !shown || !bridge ? (
            <Card>
              <Empty data-testid="this-mac-elsewhere">
                <EmptyHeader>
                  <EmptyTitle>Not available here</EmptyTitle>
                  <EmptyDescription>{COPY.thisMacElsewhere}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" render={<Link to="/compute" />}>
                    Back to Compute
                  </Button>
                </EmptyContent>
              </Empty>
            </Card>
          ) : (
            <Card>
              <Tabs
                defaultValue="terminal"
                syncParam="tab"
                data-region="compute.this-mac.tabs"
              >
                <TabsList>
                  <TabsTrigger value="terminal">Terminal</TabsTrigger>
                  <TabsTrigger value="editor">Editor</TabsTrigger>
                </TabsList>
                <TabsContent value="terminal" className="mt-4" keepMounted>
                  <LocalTerminal pty={bridge.pty} />
                </TabsContent>
                <TabsContent value="editor" className="mt-4" keepMounted>
                  <LocalEditor fs={bridge.fs} />
                </TabsContent>
              </Tabs>
            </Card>
          )}
        </div>
      </PageBody>
    </Page>
  );
}
