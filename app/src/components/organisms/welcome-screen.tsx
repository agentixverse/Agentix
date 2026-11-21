import { Button } from "@/components/atoms/button";
import { WelcomeHero } from "@/components/molecules/welcome-hero";

interface WelcomeScreenProps {
  onGetStarted: () => void;
}

export function WelcomeScreen({ onGetStarted }: WelcomeScreenProps) {
  return (
    <div className="h-full flex flex-col items-center justify-center px-4 gap-20">
      <WelcomeHero />

      {/* Action Buttons */}
      <div className="w-full max-w-md mx-auto space-y-3">
        <Button
          className="w-full h-12"
          onClick={onGetStarted}
        >
          Get Started
        </Button>
      </div>
    </div>
  );
}
