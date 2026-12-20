import { ChevronsUpDown, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemGroup,
  ItemTitle,
  ItemContent,
  ItemActions,
} from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
} from "@/components/ui/popover";

export function SelectionPopover({
  kind,
  label,
  items,
}: {
  kind: "实验" | "标的";
  label: string;
  items: { id: string; name: string; remove: () => void }[];
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" aria-live="polite">
          {label}
          <ChevronsUpDown data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <PopoverHeader>
          <PopoverTitle>已选{kind}</PopoverTitle>
        </PopoverHeader>
        <ScrollArea className="**:data-[slot=scroll-area-viewport]:max-h-[min(45dvh,20rem)] [&_[data-slot=scroll-area-viewport]>div]:!block">
          <ItemGroup>
            {items.map(({ id, name, remove }) => (
              <Item key={id} size="sm" className="flex-nowrap gap-2 px-0 py-1">
                <Badge variant="secondary">{id}</Badge>
                <ItemContent className="min-w-0">
                  <ItemTitle className="block max-w-full truncate" title={name}>
                    {name}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={"移出" + kind + " " + id}
                    onClick={remove}
                  >
                    <X />
                  </Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
