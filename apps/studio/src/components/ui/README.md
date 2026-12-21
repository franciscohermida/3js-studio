# ui

shadcn-vue components (on reka-ui), adapted.
Their changes: the import of `cn` (`src/lib/utils.ts`); and `input/Input.vue`, `checkbox/Checkbox.vue` and
`toggle-group/ToggleGroup.vue` are generic over the value they hold (`generic="T …"`, the model and the
`update:modelValue` payload both `T`), so `v-model` types what it writes back: TypeScript 7.1 checks the payload
against the bound ref, and the widest payload (`string | number`, reka's `AcceptableValue`) fails every use bound to
something narrower. A component bound with `v-model` is written the same way. Add more the same way, or with the
shadcn-vue CLI. Their colours come from shadcn's tokens, which `src/style.css` maps onto the
studio's palette.
