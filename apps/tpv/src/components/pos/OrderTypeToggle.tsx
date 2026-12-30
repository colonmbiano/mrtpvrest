"use client";
import React from "react";
import { ORDER_TYPES } from "./accounts/account";

export type OrderType = "DINE_IN" | "TAKEOUT" | "DELIVERY";

interface OrderTypeToggleProps {
  active: OrderType;
  onChange: (type: OrderType) => void;
  allowedTypes?: OrderType[];
}

const OrderTypeToggle: React.FC<OrderTypeToggleProps> = ({
  active,
  onChange,
  allowedTypes = ["DINE_IN", "TAKEOUT", "DELIVERY"],
}) => {
  const options = ORDER_TYPES.filter((t) => allowedTypes.includes(t.id));

  return (
    <div role="group" aria-label="Tipo de pedido" className="flex w-full gap-1 rounded-md bg-surf-3 p-1">
      {options.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={active === id}
          onClick={() => onChange(id)}
          className={`flex h-[44px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[8px] px-2 text-[15px] font-semibold ${
            active === id ? "bg-tx-pri text-surf-0" : "text-tx-pri active:bg-surf-hover"
          }`}
        >
          <Icon size={17} className="shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
        </button>
      ))}
    </div>
  );
};

export default OrderTypeToggle;
