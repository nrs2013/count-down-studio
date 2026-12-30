import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "@/hooks/use-toast";

export const queryClient = new QueryClient({
  // 保存に失敗したら必ず知らせる。以前は何も出ず、直したつもりの曲が
  // 元のままだった。
  mutationCache: new MutationCache({
    onError: (error) => {
      console.error("[CDS save]", error);
      toast({
        title: "保存できませんでした",
        description: "今の変更は残っていません。もう一度入れてください。続く時は Export で書き出してから開き直してください。",
        variant: "destructive",
      });
    },
  }),
  defaultOptions: {
    queries: {
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
      networkMode: "always",
    },
    mutations: {
      retry: false,
      networkMode: "always",
    },
  },
});
