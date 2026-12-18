import { Empty, LinkButton } from "@cloudflare/kumo";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { PageContainer } from "../components/PageContainer";
import { useDocumentTitle } from "../lib/use-document-title";

export function NotFoundPage() {
  useDocumentTitle("Page not found");
  return (
    <PageContainer>
      <Empty
        size="lg"
        icon={<MagnifyingGlassIcon size={64} className="text-kumo-inactive" />}
        title="Page not found"
        description="Check the address, or go back to the credentials list."
        contents={
          <LinkButton href="/" variant="primary">
            Back to credentials
          </LinkButton>
        }
      />
    </PageContainer>
  );
}
