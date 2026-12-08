import { FeesService } from './fees.service';

describe('FeesService', () => {
    it('calculates fixed 2.50 EGP fee for electricity and water', () => {
        const service = new FeesService();

        const elec = service.calculate({
            amountEgp: 350,
            billerCode: 'ELECTRO_CO',
            category: 'electricity',
        });
        expect(elec.feeEgp).toBe(2.5);
        expect(elec.totalAmountEgp).toBe(352.5);

        const water = service.calculate({
            amountEgp: 120,
            billerCode: 'AQUA_CO',
            category: 'water',
        });
        expect(water.feeEgp).toBe(2.5);
        expect(water.totalAmountEgp).toBe(122.5);
    });

    it('calculates 1.5% with 1 EGP minimum for mobile top-up', () => {
        const service = new FeesService();

        // 1.5% of 50 = 0.75 -> min is 1.00
        const low = service.calculate({
            amountEgp: 50,
            billerCode: 'TOPUP_NET',
            category: 'mobile_topup',
        });
        expect(low.feeEgp).toBe(1);

        // 1.5% of 200 = 3.00
        const normal = service.calculate({
            amountEgp: 200,
            billerCode: 'TOPUP_NET',
            category: 'mobile_topup',
        });
        expect(normal.feeEgp).toBe(3);
    });

    it('calculates tiered fee for internet (<= 200 -> 2 EGP, > 200 -> 4 EGP)', () => {
        const service = new FeesService();

        const low = service.calculate({
            amountEgp: 200,
            billerCode: 'NET_CO',
            category: 'internet',
        });
        expect(low.feeEgp).toBe(2);

        const high = service.calculate({
            amountEgp: 200.01,
            billerCode: 'NET_CO',
            category: 'internet',
        });
        expect(high.feeEgp).toBe(4);
    });

    it('applies 0 fee during active promotion period and normal fee outside', () => {
        const service = new FeesService({
            utilityFixedFeeEgp: 2.5,
            topUpPercentage: 1.5,
            topUpMinFeeEgp: 1,
            internetLowTierMaxAmountEgp: 200,
            internetLowTierFeeEgp: 2,
            internetHighTierFeeEgp: 4,
            agentCommissionRate: 0.4,
            promotionsByBiller: {
                ELECTRO_CO: {
                    startDate: new Date('2026-12-01T00:00:00Z'),
                    endDate: new Date('2026-12-31T23:59:59Z'),
                },
            },
        });

        const duringPromo = service.calculate({
            amountEgp: 350,
            billerCode: 'ELECTRO_CO',
            category: 'electricity',
            at: new Date('2026-12-15T12:00:00Z'),
        });
        expect(duringPromo.promotionApplied).toBe(true);
        expect(duringPromo.feeEgp).toBe(0);
        expect(duringPromo.totalAmountEgp).toBe(350);

        const afterPromo = service.calculate({
            amountEgp: 350,
            billerCode: 'ELECTRO_CO',
            category: 'electricity',
            at: new Date('2027-01-05T12:00:00Z'),
        });
        expect(afterPromo.promotionApplied).toBe(false);
        expect(afterPromo.feeEgp).toBe(2.5);
    });

    it('calculates 40% agent commission only when payment is completed', () => {
        const service = new FeesService();

        const completedWithAgent = service.calculate({
            amountEgp: 350,
            billerCode: 'ELECTRO_CO',
            category: 'electricity',
            hasAgent: true,
            paymentCompleted: true,
        });
        // 40% of 2.50 = 1.00
        expect(completedWithAgent.agentCommissionEgp).toBe(1);

        const failedWithAgent = service.calculate({
            amountEgp: 350,
            billerCode: 'ELECTRO_CO',
            category: 'electricity',
            hasAgent: true,
            paymentCompleted: false,
        });
        expect(failedWithAgent.agentCommissionEgp).toBe(0);
    });
});