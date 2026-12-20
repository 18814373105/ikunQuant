import type { ReactNode } from "react";
import { CircleAlert, RotateCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";

export function RequestError({
  title,
  error,
  retry,
  children,
}: {
  title: string;
  error: string;
  retry?: () => void;
  children?: ReactNode;
}) {
  const technical = error.length > 96 || /https?:\/\/|^Error:|\n/i.test(error);
  return (
    <Alert variant="destructive" className="min-w-0 shrink-0">
      <CircleAlert />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="min-w-0 gap-2">
        {technical ? (
          <Accordion type="single" collapsible className="w-full min-w-0">
            <AccordionItem value="error">
              <AccordionTrigger className="flex-none py-1">
                查看错误详情
              </AccordionTrigger>
              <AccordionContent className="max-h-32 overflow-y-auto pb-1 whitespace-pre-wrap wrap-anywhere">
                {error}
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        ) : (
          error !== title && <p className="wrap-anywhere">{error}</p>
        )}
        {(retry || children) && (
          <div className="flex flex-wrap gap-2">
            {retry && (
              <Button type="button" size="sm" variant="outline" onClick={retry}>
                <RotateCw data-icon="inline-start" />
                重试
              </Button>
            )}
            {children}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}
