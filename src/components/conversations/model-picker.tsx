"use client";

import { Select } from "@base-ui/react/select";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Image as ImageIcon, ImageOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ModelCatalog, ModelProfileMetadata } from "@/lib/conversations/contracts";
import { api } from "./api";

export function useModelCatalog() {
  return useQuery({ queryKey: ["models"], queryFn: () => api<ModelCatalog>("/api/models"), retry: false });
}

type ModelPickerProps = {
  models: ModelProfileMetadata[];
  modelId: string | null;
  model?: ModelProfileMetadata;
  unavailable?: boolean;
  disabled: boolean;
  onChange: (id: string) => void;
};

function VisionCapability({ supported }: { supported: boolean }) {
  return supported ? <span className="model-capability" aria-label="支持图片"><ImageIcon size={13} aria-hidden /><span>支持图片</span></span>
    : <span className="model-capability" aria-label="仅文本"><ImageOff size={13} aria-hidden /><span>仅文本</span></span>;
}

export function ModelPicker({ models, modelId, model, unavailable, disabled, onChange }: ModelPickerProps) {
  return <Select.Root value={model?.id ?? null} disabled={disabled || !models.length} onValueChange={(id) => {
    if (id !== null && id !== modelId) onChange(id);
  }}>
    <Select.Trigger aria-label="选择模型" className="model-trigger" data-unavailable={unavailable || undefined}
      render={<Button variant="ghost" type="button" />}>
      <span className="model-label">{model?.label ?? (unavailable ? "模型不可用" : "选择模型")}</span>
      {model && <VisionCapability supported={model.supportsVision} />}
      <Select.Icon><ChevronDown size={14} aria-hidden /></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Positioner className="model-positioner" side="top" align="end" sideOffset={6} alignItemWithTrigger={false}>
        <Select.Popup className="model-popup">
          <Select.List>
            {models.map((option) => <Select.Item key={option.id} value={option.id} className="model-option">
              <Select.ItemText>{option.label}</Select.ItemText>
              <span className="model-option-meta">
                <VisionCapability supported={option.supportsVision} />
                <span>{option.contextWindow.toLocaleString("zh-CN")} Token</span>
              </span>
              <Select.ItemIndicator><Check size={14} aria-hidden /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>;
}
